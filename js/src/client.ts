import { MicroworkerConnectionError, MicroworkerError } from './errors.js';
import { MicroworkerApi } from './generated.js';
import type { CallOptions, ListTasksParams, MediaFile, TaskSummary, UpdateTaskResult } from './types.js';

export const VERSION = '1.1.0';
export const DEFAULT_BASE_URL = 'https://microworker.app/api/v1';

export interface MicroworkerOptions {
  /** An API key from https://microworker.app/developers/ (`mwk_…`). Server-side only. */
  apiKey: string;
  /** Defaults to https://microworker.app/api/v1. */
  baseUrl?: string;
  /** Per-attempt timeout in milliseconds. Default 30 000. */
  timeoutMs?: number;
  /** Extra attempts after the first. Default 2. */
  maxRetries?: number;
  /**
   * Send an `Idempotency-Key` with every call that changes something (default true; never on a dry run). One key per call,
   * the same on each of its retries: the API then runs it once, however often it is sent, so a timeout, a dropped
   * connection is retried safely — never a second task or a second charge.
   */
  idempotencyKeys?: boolean;
  /**
   * Retry POST/PATCH after a network failure or a 5xx even WITHOUT an Idempotency-Key (only with idempotencyKeys: false):
   * a request that reached the server may have been carried out (a second create makes a second draft). 429 is always
   * retried, because the rate limiter answers before anything happens.
   */
  retryNonIdempotent?: boolean;
  /** The longest single wait the client accepts from Retry-After before giving up. Default 60 000 ms. */
  maxRetryDelayMs?: number;
  /**
   * Send `Microworker-Strict: true` (default true): a field the API does not take is refused (400 validation_failed,
   * `unknown_fields`) before anything is done, instead of being ignored. Set false to have such fields only listed in
   * the answer's `ignored_fields`.
   */
  strict?: boolean;
  /** A fetch implementation. Defaults to the global fetch (Node 18+). */
  fetch?: typeof fetch;
  /** Appended to the User-Agent header. */
  userAgent?: string;
}

const IDEMPOTENT = new Set(['GET', 'HEAD', 'DELETE', 'OPTIONS']);
const CHANGES = new Set(['POST', 'PATCH', 'PUT']);

/** A random UUID (v4) for an Idempotency-Key: the platform's crypto where there is one. */
function newIdempotencyKey(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string; getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The Microworker API client. Every operation of https://microworker.app/api/v1/openapi.json is a method (generated.ts,
 * named by its operationId, e.g. `createTask`, `fundTask`, `rejectSubmission`); a few helpers are added here.
 *
 * ```ts
 * import { Microworker } from 'microworker';
 * const mw = new Microworker({ apiKey: process.env.MW_KEY! });
 * const body = { title: 'Visit our site', instructions: '1. Open https://example.com\n2. Send a screenshot',
 *   proofs: [{ type: 'screenshot', note: 'The home page' }], reward_minor: 5, slots_total: 20, fund: true };
 * console.log(await mw.createTask({ ...body, dry_run: true }));   // checks everything, charges nothing
 * const task = await mw.createTask(body);                          // posts and pays for it
 * ```
 */
export class Microworker extends MicroworkerApi {
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryNonIdempotent: boolean;
  private readonly idempotencyKeys: boolean;
  private readonly maxRetryDelayMs: number;
  private readonly strict: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;

  constructor(options: MicroworkerOptions) {
    super();
    if (!options || !options.apiKey) throw new Error('Microworker: an apiKey is required');
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxRetries = Math.max(0, options.maxRetries ?? 2);
    this.retryNonIdempotent = !!options.retryNonIdempotent;
    this.idempotencyKeys = options.idempotencyKeys !== false;
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? 60_000;
    this.strict = options.strict !== false;
    const f = options.fetch || (globalThis as { fetch?: typeof fetch }).fetch;
    if (!f) throw new Error('Microworker: no fetch available; use Node 18+ or pass options.fetch');
    this.fetchImpl = f;
    this.userAgent = `microworker-js/${VERSION}${options.userAgent ? ' ' + options.userAgent : ''}`;
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────────────────────

  /** Pause a live task (updateTask with action "pause"). */
  pauseTask(id: number): Promise<UpdateTaskResult> {
    return this.updateTask(id, { action: 'pause' });
  }

  /** Resume a paused task (updateTask with action "unpause"). */
  resumeTask(id: number): Promise<UpdateTaskResult> {
    return this.updateTask(id, { action: 'unpause' });
  }

  /** Cancel a task; what is left in it comes back to your balance (updateTask with action "cancel"). */
  cancelTask(id: number): Promise<UpdateTaskResult> {
    return this.updateTask(id, { action: 'cancel' });
  }

  /** Every task, page by page (listTasks under the hood). */
  async *iterateTasks(params: Omit<ListTasksParams, 'page'> = {}): AsyncGenerator<TaskSummary, void, undefined> {
    const pageSize = params.pageSize ?? 100;
    for (let page = 1; ; page++) {
      const { rows = [], total = 0 } = (await this.listTasks({ ...params, page, pageSize })) as { rows?: TaskSummary[]; total?: number };
      for (const row of rows) yield row;
      if (rows.length < pageSize || page * pageSize >= total) return;
    }
  }

  /** Every proof on every task, following `next_cursor` (listAllSubmissions under the hood). */
  async *iterateSubmissions(params: { status?: string; task_id?: number; order_ref?: string; updated_since?: string; limit?: number } = {}): AsyncGenerator<Record<string, unknown>, void, undefined> {
    let cursor: string | undefined;
    for (;;) {
      const page = (await this.listAllSubmissions({ ...params, ...(cursor ? { cursor } : {}) } as never)) as { rows?: Record<string, unknown>[]; next_cursor?: string | null };
      for (const row of page.rows || []) yield row;
      if (!page.next_cursor) return;
      cursor = page.next_cursor;
    }
  }

  /**
   * Attach pictures or video to a draft. `stepIndex[i]` (0-based) is the instruction step file i belongs to; omit it, or
   * pass null for a file, to attach it to the whole posting (addTaskMedia with the multipart body built for you).
   */
  uploadTaskMedia(id: number, files: MediaFile[], stepIndex?: (number | null)[]) {
    if (!files.length) throw new Error('uploadTaskMedia: no files');
    const form = new FormData();
    files.forEach((f, i) => {
      const blob = f.data instanceof Blob
        ? (f.contentType && !f.data.type ? new Blob([f.data], { type: f.contentType }) : f.data)
        : new Blob([f.data as BlobPart], { type: f.contentType || 'application/octet-stream' });
      form.append('media', blob, f.filename);
      if (stepIndex) form.append('step_index', stepIndex[i] == null ? '' : String(stepIndex[i]));
    });
    return this.addTaskMedia(id, form);
  }

  // ── Transport ───────────────────────────────────────────────────────────────────────────────

  /** Send one request to any v1 path. Every generated method goes through it; available for new endpoints. */
  async request<T>(method: string, path: string, opts: CallOptions = {}): Promise<T> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(opts.query || {})) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: opts.raw ? '*/*' : 'application/json',
      'User-Agent': this.userAgent
    };
    if (this.strict) headers['Microworker-Strict'] = 'true';
    let body: BodyInit | undefined;
    if (opts.form) body = opts.form;
    else if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    }
    // Safe retries: one key for this call, the same on every retry of it (never on a dry run, which changes nothing).
    const dryRun = !!opts.json && typeof opts.json === 'object' && (opts.json as { dry_run?: unknown }).dry_run === true;
    const keyed = this.idempotencyKeys && CHANGES.has(method) && !dryRun;
    if (keyed) headers['Idempotency-Key'] = newIdempotencyKey();
    const retryOnFailure = IDEMPOTENT.has(method) || keyed || this.retryNonIdempotent;

    for (let attempt = 0; ; attempt++) {
      const last = attempt >= this.maxRetries;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      let response: Response;
      try {
        response = await this.fetchImpl(url, { method, headers, body, signal: controller.signal });
      } catch (err) {
        clearTimeout(timer);
        if (!last && retryOnFailure) {
          await sleep(this.backoff(attempt));
          continue;
        }
        const timedOut = (err as { name?: string })?.name === 'AbortError';
        throw new MicroworkerConnectionError(timedOut ? `Request timed out after ${this.timeoutMs} ms` : 'Network error', err);
      }
      clearTimeout(timer);

      // 409 with Retry-After on a keyed call: idempotency_key_in_use — the first attempt is still running; its answer follows.
      const inUse = keyed && response.status === 409 && response.headers.has('retry-after');
      const retryable = response.status === 429 || inUse || (response.status >= 500 && retryOnFailure);
      if (retryable && !last) {
        const wait = this.retryDelay(response, attempt);
        if (wait !== null) {
          await response.arrayBuffer().catch(() => undefined);
          await sleep(wait);
          continue;
        }
      }

      if (!response.ok) {
        let parsed: Record<string, unknown> = {};
        const text = await response.text().catch(() => '');
        try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { message: text.slice(0, 500) }; }
        const code = typeof parsed.error === 'string' ? parsed.error : `http_${response.status}`;
        throw new MicroworkerError(response.status, code, parsed, response.headers.get('microworker-request-id'));
      }
      if (opts.raw) {
        return { data: await response.arrayBuffer(), contentType: response.headers.get('content-type') } as T;
      }
      const text = await response.text();
      return (text ? JSON.parse(text) : {}) as T;
    }
  }

  private backoff(attempt: number): number {
    const base = Math.min(8000, 500 * 2 ** attempt);
    return base / 2 + Math.random() * (base / 2);
  }

  /** How long to wait before retrying, or null when the server asks for longer than we accept. */
  private retryDelay(response: Response, attempt: number): number | null {
    const retryAfter = response.headers.get('retry-after');
    let wait: number | undefined;
    if (retryAfter) {
      const secs = Number(retryAfter);
      if (Number.isFinite(secs)) wait = secs * 1000;
      else {
        const when = Date.parse(retryAfter);
        if (!Number.isNaN(when)) wait = Math.max(0, when - Date.now());
      }
    }
    if (wait === undefined && response.status === 429) {
      const reset = Number(response.headers.get('ratelimit-reset'));
      if (Number.isFinite(reset) && reset >= 0) wait = reset * 1000;
    }
    if (wait === undefined) wait = this.backoff(attempt);
    return wait > this.maxRetryDelayMs ? null : wait;
  }
}
