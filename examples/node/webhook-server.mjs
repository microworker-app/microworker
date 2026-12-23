// Receive Microworker webhooks with Node's own http server (no framework). Node 18+.
//   MW_WEBHOOK_SECRET=whsec_… node webhook-server.mjs
// Register the public https address with POST /webhooks; POST /webhooks/{id}/test sends a signed sample.
import http from 'node:http';
import { verifyWebhook, WebhookSignatureError } from 'microworker';

http
  .createServer((req, res) => {
    if (req.method !== 'POST') return res.writeHead(405).end();
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        // The RAW body, exactly as received: a re-serialized object would not match the signature.
        const event = verifyWebhook(Buffer.concat(chunks), req.headers['microworker-signature'], process.env.MW_WEBHOOK_SECRET);
        console.log(event.type, JSON.stringify(event.data));
        res.writeHead(200).end(); // any 2xx acknowledges; anything else is retried for about two days
      } catch (e) {
        res.writeHead(e instanceof WebhookSignatureError ? 401 : 500).end();
      }
    });
  })
  .listen(8080, () => console.log('listening on :8080'));
