import { createHmac, timingSafeEqual } from 'node:crypto';
import { WebhookSignatureError } from './errors.js';
import type { WebhookEvent } from './types.js';

/** The HMAC Microworker sends: hex SHA-256 of "<timestamp>.<raw body>", keyed with the endpoint secret. */
export function computeSignature(secret: string, timestamp: number | string, body: string | Uint8Array): string {
  const raw = typeof body === 'string' ? body : Buffer.from(body).toString('utf8');
  return createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest('hex');
}

/**
 * Verify a webhook request and return its parsed event.
 *
 * @param body       The RAW request body exactly as received (string, Buffer or Uint8Array) —
 *                   not a re-serialized object, or the signature will not match.
 * @param header     The `Microworker-Signature` header: `t=<unix seconds>,v1=<hex>`.
 * @param secret     The endpoint's `whsec_…` secret, shown once when you created the webhook.
 * @param toleranceSec  Reject a timestamp further than this from now (default 300 s, as the docs advise).
 * @throws WebhookSignatureError when the header is missing, malformed, stale or does not match.
 */
export function verifyWebhook(
  body: string | Uint8Array,
  header: string | null | undefined,
  secret: string,
  toleranceSec = 300,
  nowSec: number = Math.floor(Date.now() / 1000)
): WebhookEvent {
  if (!secret) throw new WebhookSignatureError('No webhook secret configured');
  if (!header) throw new WebhookSignatureError('Missing Microworker-Signature header');
  let timestamp: number | undefined;
  const candidates: string[] = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === 't' && /^\d+$/.test(v)) timestamp = Number(v);
    else if (k === 'v1' && /^[0-9a-f]{64}$/i.test(v)) candidates.push(v.toLowerCase());
  }
  if (timestamp === undefined || candidates.length === 0) throw new WebhookSignatureError('Malformed Microworker-Signature header');
  if (toleranceSec > 0 && Math.abs(nowSec - timestamp) > toleranceSec) throw new WebhookSignatureError('Webhook timestamp is outside the tolerance');
  const expected = Buffer.from(computeSignature(secret, timestamp, body), 'hex');
  const ok = candidates.some((c) => {
    const given = Buffer.from(c, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!ok) throw new WebhookSignatureError('Webhook signature does not match');
  const raw = typeof body === 'string' ? body : Buffer.from(body).toString('utf8');
  try {
    return JSON.parse(raw) as WebhookEvent;
  } catch {
    throw new WebhookSignatureError('Webhook body is not valid JSON');
  }
}
