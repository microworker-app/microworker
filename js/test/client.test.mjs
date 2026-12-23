import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import { Microworker, MicroworkerError, MicroworkerConnectionError, verifyWebhook, computeSignature, WebhookSignatureError, OPERATIONS } from '../dist/esm/index.js';

// A tiny mock of the Microworker API: each test queues handlers; every request is recorded.
let server, baseUrl;
const queue = [];
const seen = [];
before(async () => {
  server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      const handler = queue.shift();
      if (!handler) { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"error":"no_handler"}'); return; }
      handler(req, res, body);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
});
after(() => new Promise((r) => server.close(r)));

const json = (status, obj, headers = {}) => (req, res) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(obj));
};
const client = (opts = {}) => new Microworker({ apiKey: 'mwk_test', baseUrl, ...opts });
const reset = () => { queue.length = 0; seen.length = 0; };

test('sends the key, a user agent and JSON; parses the answer', async () => {
  reset();
  queue.push(json(201, { id: 311, budget_minor: 1250, fee_minor: 162, total_minor: 1412 }));
  const task = await client().createTask({ title: 'Test our signup flow', instructions: '1. Open the link\n2. Sign up', reward_minor: 25, slots_total: 50 });
  assert.equal(task.id, 311);
  const r = seen[0];
  assert.equal(r.method, 'POST');
  assert.equal(r.url, '/api/v1/tasks');
  assert.equal(r.headers.authorization, 'Bearer mwk_test');
  assert.match(r.headers['user-agent'], /^microworker-js\/1\.1\.0/);
  assert.equal(r.headers['microworker-strict'], 'true', 'unknown fields are refused, not ignored');
  assert.equal(r.headers['content-type'], 'application/json');
  assert.equal(JSON.parse(r.body.toString()).slots_total, 50);
});

test('builds query strings and leaves out empty values', async () => {
  reset();
  queue.push(json(200, { rows: [], total: 0, page: 2, pageSize: 25 }));
  await client().listTasks({ status: 'open', page: 2 });
  assert.equal(seen[0].url, '/api/v1/tasks?status=open&page=2');
});

test('answers come back as the API sends them; path and query parameters go where they belong', async () => {
  reset();
  queue.push(json(200, { rows: [{ id: 1, slug: 'testing', name: 'Testing', min_plan: null }] }));
  queue.push(json(200, { deposit: { id: 9, amount_minor: 2000, status: 'pending' } }));
  queue.push(json(200, { task_id: 4, rows: [{ id: 77, status: 'pending' }] }));
  const mw = client();
  assert.equal((await mw.listCategories()).rows[0].slug, 'testing');
  assert.equal((await mw.getDeposit(9)).deposit.amount_minor, 2000);
  const subs = await mw.listSubmissions(4, { status: 'pending' });
  assert.equal(subs.rows[0].id, 77);
  assert.equal(seen[2].url, '/api/v1/tasks/4/submissions?status=pending');
});

test('every operation of the API is a method (generated from its document), and strict mode can be turned off', async () => {
  const mw = client({ strict: false });
  const ids = Object.keys(OPERATIONS);
  assert.ok(ids.length >= 60);
  for (const id of ids) assert.equal(typeof mw[id], 'function', id);
  assert.deepEqual(OPERATIONS.createTask, { method: 'POST', path: '/tasks', scope: 'tasks' });
  reset();
  queue.push(json(200, { ok: true, ts: 1 }));
  await mw.getHealth();
  assert.equal(seen[0].url, '/api/v1/health');
  assert.equal(seen[0].headers['microworker-strict'], undefined);
});

test('maps an error answer to MicroworkerError with its code and extra fields', async () => {
  reset();
  queue.push(json(402, { error: 'insufficient_balance', available_minor: 150, needed_minor: 205, message: 'Your balance cannot pay for this.', docs_url: 'https://microworker.app/api-docs/errors/#insufficient_balance', request_id: 'req_abc' }, { 'microworker-request-id': 'req_abc' }));
  queue.push(json(400, { error: 'validation_failed', issues: [{ path: ['title'] }] }));
  queue.push(json(403, { error: 'insufficient_scope', required: 'fund' }));
  const mw = client();
  await assert.rejects(mw.fundTask(5), (e) => e instanceof MicroworkerError && e.status === 402 && e.code === 'insufficient_balance'
    && e.requestId === 'req_abc' && e.docsUrl.endsWith('#insufficient_balance') && /Your balance cannot pay/.test(e.message) && e.body.needed_minor === 205);
  await assert.rejects(mw.createTask({ title: 'x', instructions: 'y', reward_minor: 1, slots_total: 1 }),
    (e) => e.code === 'validation_failed' && Array.isArray(e.issues) && e.issues.length === 1);
  await assert.rejects(mw.fundTask(5), (e) => e.code === 'insufficient_scope' && e.body.required === 'fund');
});

test('retries a 429 (even a POST) after Retry-After', async () => {
  reset();
  queue.push(json(429, { error: 'rate_limit_exceeded' }, { 'retry-after': '0' }));
  queue.push(json(200, { ok: true, escrow_minor: 1412 }));
  const out = await client().fundTask(5);
  assert.equal(out.escrow_minor, 1412);
  assert.equal(seen.length, 2);
});

test('uses RateLimit-Reset when a 429 has no Retry-After', async () => {
  reset();
  queue.push(json(429, { error: 'rate_limit_exceeded' }, { 'ratelimit-reset': '0' }));
  queue.push(json(200, { user: { id: 1 } }));
  await client().getMe();
  assert.equal(seen.length, 2);
});

test('gives up when the server asks to wait longer than maxRetryDelayMs', async () => {
  reset();
  queue.push(json(429, { error: 'rate_limit_exceeded' }, { 'retry-after': '120' }));
  await assert.rejects(client({ maxRetryDelayMs: 1000 }).getMe(), (e) => e.status === 429);
  assert.equal(seen.length, 1);
});

const TASK_BODY = { title: 'Title ok', instructions: 'Long enough instructions', reward_minor: 5, slots_total: 1 };

test('a call that changes something carries ONE Idempotency-Key, sent again on each retry; a GET and a dry run none', async () => {
  reset();
  queue.push(json(500, { error: 'internal_error' }));
  queue.push(json(201, { id: 9 }));
  const made = await client().createTask(TASK_BODY);
  assert.equal(made.id, 9);
  assert.equal(seen.length, 2, 'a POST with a key is retried after a 5xx');
  const key = seen[0].headers['idempotency-key'];
  assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(seen[1].headers['idempotency-key'], key, 'the same key on the retry');
  // A dropped connection: retried with the same key too.
  reset();
  queue.push((req) => req.socket.destroy());
  queue.push(json(201, { id: 10 }));
  await client().createTask(TASK_BODY);
  assert.equal(seen.length, 2);
  assert.equal(seen[1].headers['idempotency-key'], seen[0].headers['idempotency-key']);
  // The first attempt still running (409 idempotency_key_in_use with Retry-After): waited for, same key.
  reset();
  queue.push(json(409, { error: 'idempotency_key_in_use' }, { 'retry-after': '0' }));
  queue.push(json(201, { id: 11 }));
  assert.equal((await client().createTask(TASK_BODY)).id, 11);
  assert.equal(seen[1].headers['idempotency-key'], seen[0].headers['idempotency-key']);
  // Two calls are two actions: two keys.
  reset();
  queue.push(json(201, { id: 1 }));
  queue.push(json(201, { id: 2 }));
  const c = client();
  await c.createTask(TASK_BODY);
  await c.createTask(TASK_BODY);
  assert.notEqual(seen[0].headers['idempotency-key'], seen[1].headers['idempotency-key']);
  // A dry run changes nothing and a GET reads: no key (a GET is retried as before).
  reset();
  queue.push(json(200, { dry_run: true }));
  await client().createTask({ ...TASK_BODY, dry_run: true });
  assert.equal(seen[0].headers['idempotency-key'], undefined);
  reset();
  queue.push(json(503, { error: 'api_unavailable' }));
  queue.push(json(200, { rows: [], total: 0, page: 1, pageSize: 25 }));
  await client().listTasks();
  assert.equal(seen.length, 2);
  assert.equal(seen[0].headers['idempotency-key'], undefined);
});

test('idempotencyKeys: false sends none, and a POST is then not retried after a 500', async () => {
  reset();
  queue.push(json(500, { error: 'internal_error' }));
  await assert.rejects(client({ idempotencyKeys: false }).createTask(TASK_BODY), (e) => e.status === 500);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].headers['idempotency-key'], undefined);
});

test('retryNonIdempotent lets a POST retry after a 5xx', async () => {
  reset();
  queue.push(json(502, {}));
  queue.push(json(200, { ok: true }));
  await client({ retryNonIdempotent: true }).rejectSubmission(8, { rejection_reason: 'Proof does not show the profile' });
  assert.equal(seen.length, 2);
  assert.deepEqual(JSON.parse(seen[1].body.toString()), { rejection_reason: 'Proof does not show the profile' });
});

test('a connection failure surfaces as MicroworkerConnectionError', async () => {
  const mw = new Microworker({ apiKey: 'k', baseUrl: 'http://127.0.0.1:1/api/v1', maxRetries: 0 });
  await assert.rejects(mw.getMe(), (e) => e instanceof MicroworkerConnectionError);
});

test('downloads a proof file as bytes with its content type', async () => {
  reset();
  queue.push((req, res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47])); });
  const f = await client().getProofFile('9c2e.png');
  assert.equal(f.contentType, 'image/png');
  assert.deepEqual([...new Uint8Array(f.data)], [0x89, 0x50, 0x4e, 0x47]);
  assert.equal(seen[0].url, '/api/v1/proofs/9c2e.png');
});

test('uploads media as multipart "media" files with positional step_index', async () => {
  reset();
  queue.push(json(201, { ok: true, media: [{ id: 1, kind: 'image', url: '/u/a.png', step_index: 0 }, { id: 2, kind: 'image', url: '/u/b.png', step_index: null }] }));
  const { media } = await client().uploadTaskMedia(31, [
    { data: new Uint8Array([1, 2, 3]), filename: 'where-to-tap.png', contentType: 'image/png' },
    { data: new Blob([new Uint8Array([4, 5])], { type: 'image/png' }), filename: 'done.png' }
  ], [0, null]);
  assert.equal(media.length, 2);
  const r = seen[0];
  assert.match(r.headers['content-type'], /^multipart\/form-data; boundary=/);
  const text = r.body.toString('latin1');
  assert.equal((text.match(/name="media"; filename="/g) || []).length, 2);
  assert.match(text, /name="step_index"\r\n\r\n0\r\n/);
  assert.match(text, /filename="where-to-tap.png"\r\nContent-Type: image\/png/);
});

test('iterateTasks walks every page', async () => {
  reset();
  queue.push(json(200, { rows: [{ id: 3 }, { id: 2 }], total: 3, page: 1, pageSize: 2 }));
  queue.push(json(200, { rows: [{ id: 1 }], total: 3, page: 2, pageSize: 2 }));
  const ids = [];
  for await (const t of client().iterateTasks({ pageSize: 2 })) ids.push(t.id);
  assert.deepEqual(ids, [3, 2, 1]);
  const u = new URL(seen[1].url, 'http://x');
  assert.deepEqual([u.pathname, u.searchParams.get('page'), u.searchParams.get('pageSize')], ['/api/v1/tasks', '2', '2']);
});

test('pause / resume / cancel send the right action', async () => {
  reset();
  queue.push(json(200, { ok: true }), json(200, { ok: true }), json(200, { ok: true, refunded_minor: 900 }));
  const mw = client();
  await mw.pauseTask(7); await mw.resumeTask(7);
  const c = await mw.cancelTask(7);
  assert.equal(c.refunded_minor, 900);
  assert.deepEqual(seen.map((s) => [s.method, JSON.parse(s.body.toString()).action]), [['PATCH', 'pause'], ['PATCH', 'unpause'], ['PATCH', 'cancel']]);
});

// ── Webhooks ────────────────────────────────────────────────────────────────────────────────────
const secret = 'whsec_' + 'x'.repeat(43);
const body = JSON.stringify({ id: 'evt_1', type: 'submission.created', created: 1760000000, data: { submission: { id: 5, task_id: 9 } } });
const now = 1760000000;
const header = (t, b = body, s = secret) => `t=${t},v1=${createHmac('sha256', s).update(`${t}.${b}`).digest('hex')}`;

test('verifyWebhook accepts a genuine delivery and returns the event', () => {
  const ev = verifyWebhook(body, header(now), secret, 300, now + 10);
  assert.equal(ev.type, 'submission.created');
  assert.equal(ev.data.submission.task_id, 9);
  assert.equal(computeSignature(secret, now, body), header(now).split('v1=')[1]);
  const fromBuffer = verifyWebhook(Buffer.from(body), header(now), secret, 300, now);
  assert.equal(fromBuffer.id, 'evt_1');
});

test('verifyWebhook rejects tampering, the wrong secret, staleness and bad headers', () => {
  const bad = (fn) => assert.throws(fn, WebhookSignatureError);
  bad(() => verifyWebhook(body.replace('"id":5', '"id":6'), header(now), secret, 300, now));
  bad(() => verifyWebhook(body, header(now, body, 'whsec_other'), secret, 300, now));
  bad(() => verifyWebhook(body, header(now), secret, 300, now + 301));
  bad(() => verifyWebhook(body, 'v1=abc', secret, 300, now));
  bad(() => verifyWebhook(body, undefined, secret));
  bad(() => verifyWebhook(body, header(now), '', 300, now));
});

test('the CommonJS build works the same way', () => {
  const require = createRequire(import.meta.url);
  const cjs = require('../dist/cjs/index.js');
  assert.equal(typeof cjs.Microworker, 'function');
  assert.equal(cjs.verifyWebhook(body, header(now), secret, 300, now).id, 'evt_1');
});
