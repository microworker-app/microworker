/**
 * An error answer from the Microworker API. `code` is the API's stable machine-readable `error` string (e.g.
 * `insufficient_balance`, `invalid_task_state`, `rate_limit_exceeded`); branch on it. `message` is the API's own sentence
 * (what happened and what to do), `docsUrl` that code's page, `requestId` the request's id (quote it to support), `fields`
 * which fields were wrong. `status` is the HTTP status; `body` the whole parsed answer (`issues`, `required`, `min_minor` …).
 */
export class MicroworkerError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: Record<string, unknown>;
  /** The request's id (Microworker-Request-Id), when the API sent one. */
  readonly requestId: string | null;
  /** The error code's line on https://microworker.app/api-docs/errors/. */
  readonly docsUrl: string | null;
  /** On validation_failed: each wrong field and how to fix it. */
  readonly fields?: Array<{ field: string; message: string }>;
  /** Present on 400 `validation_failed`: the validator's own list. */
  readonly issues?: unknown[];

  constructor(status: number, code: string, body: Record<string, unknown> = {}, requestId: string | null = null) {
    const said = typeof body.message === 'string' ? body.message : '';
    super(`Microworker API ${status}: ${code}${said ? ` — ${said}` : ''}`);
    this.name = 'MicroworkerError';
    this.status = status;
    this.code = code;
    this.body = body;
    this.requestId = requestId ?? (typeof body.request_id === 'string' ? body.request_id : null);
    this.docsUrl = typeof body.docs_url === 'string' ? body.docs_url : null;
    if (Array.isArray(body.fields)) this.fields = body.fields as Array<{ field: string; message: string }>;
    if (Array.isArray(body.issues)) this.issues = body.issues;
  }
}

/** The request never got an answer (network failure, DNS, or the client's own timeout). */
export class MicroworkerConnectionError extends Error {
  readonly cause?: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'MicroworkerConnectionError';
    this.cause = cause;
  }
}

/** A webhook request failed verification. Do not process its body. */
export class WebhookSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebhookSignatureError';
  }
}
