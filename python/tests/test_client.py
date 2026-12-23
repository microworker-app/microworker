import hashlib
import hmac
import json
import os
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from microworker import (  # noqa: E402
    OPERATIONS, MediaFile, Microworker, MicroworkerConnectionError, MicroworkerError, WebhookSignatureError,
    compute_signature, verify_webhook,
)

QUEUE = []
SEEN = []


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):  # keep test output quiet
        pass

    def _handle(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        SEEN.append({"method": self.command, "path": self.path, "headers": dict(self.headers), "body": body})
        if not QUEUE:
            self._send(500, {"error": "no_handler"})
            return
        QUEUE.pop(0)(self)

    def _send(self, status, obj=None, headers=None, raw=None, ctype="application/json"):
        payload = raw if raw is not None else json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(payload)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(payload)

    do_GET = do_POST = do_PATCH = do_DELETE = _handle


def reply(status, obj=None, headers=None, raw=None, ctype="application/json"):
    return lambda h: h._send(status, obj, headers, raw, ctype)


class ClientTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}/api/v1"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        QUEUE.clear()
        SEEN.clear()

    def client(self, **kw):
        return Microworker("mwk_test", base_url=self.base, **kw)

    def test_sends_key_user_agent_and_json(self):
        QUEUE.append(reply(201, {"id": 311, "total_minor": 1412}))
        task = self.client().create_task({"title": "Test our signup flow", "instructions": "1. Open\n2. Sign up", "reward_minor": 25, "slots_total": 50})
        self.assertEqual(task["id"], 311)
        r = SEEN[0]
        self.assertEqual((r["method"], r["path"]), ("POST", "/api/v1/tasks"))
        self.assertEqual(r["headers"]["Authorization"], "Bearer mwk_test")
        self.assertTrue(r["headers"]["User-Agent"].startswith("microworker-python/1.0.0"))
        self.assertEqual(r["headers"].get("Microworker-Strict"), "true")
        self.assertEqual(json.loads(r["body"])["slots_total"], 50)

    def test_query_and_unwrapping(self):
        QUEUE.extend([
            reply(200, {"rows": [], "total": 0, "page": 2, "pageSize": 25}),
            reply(200, {"rows": [{"id": 1, "slug": "testing"}]}),
            reply(200, {"deposit": {"id": 9, "amount_minor": 2000}}),
            reply(200, {"task_id": 4, "rows": [{"id": 77}]}),
        ])
        mw = self.client()
        mw.list_tasks(status="open", page=2)
        self.assertEqual(SEEN[0]["path"], "/api/v1/tasks?status=open&page=2")
        self.assertEqual(mw.list_categories()["rows"][0]["slug"], "testing")
        self.assertEqual(mw.get_deposit(9)["deposit"]["amount_minor"], 2000)
        self.assertEqual(mw.list_submissions(4, status="pending")["rows"][0]["id"], 77)
        self.assertEqual(SEEN[3]["path"], "/api/v1/tasks/4/submissions?status=pending")

    def test_error_mapping(self):
        QUEUE.extend([
            reply(402, {"error": "insufficient_balance"}),
            reply(400, {"error": "validation_failed", "issues": [{"path": ["title"]}]}),
        ])
        mw = self.client()
        with self.assertRaises(MicroworkerError) as ctx:
            mw.fund_task(5)
        self.assertEqual((ctx.exception.status, ctx.exception.code), (402, "insufficient_balance"))
        with self.assertRaises(MicroworkerError) as ctx:
            mw.create_task({"title": "x", "instructions": "y", "reward_minor": 1, "slots_total": 1})
        self.assertEqual(ctx.exception.code, "validation_failed")
        self.assertEqual(len(ctx.exception.issues), 1)

    def test_every_operation_is_a_method_and_errors_say_more(self):
        mw = self.client(strict=False)
        self.assertGreaterEqual(len(OPERATIONS), 60)
        for name in OPERATIONS:
            self.assertTrue(callable(getattr(mw, name, None)), name)
        self.assertEqual(OPERATIONS["create_task"], ("POST", "/tasks", "tasks"))
        QUEUE.append(reply(402, {"error": "insufficient_balance", "message": "Your balance cannot pay for this.",
                                 "docs_url": "https://microworker.app/api-docs/errors/#insufficient_balance", "request_id": "req_abc"},
                           {"Microworker-Request-Id": "req_abc"}))
        with self.assertRaises(MicroworkerError) as ctx:
            mw.fund_task(5)
        e = ctx.exception
        self.assertEqual((e.code, e.request_id, e.api_message), ("insufficient_balance", "req_abc", "Your balance cannot pay for this."))
        self.assertTrue(e.docs_url.endswith("#insufficient_balance"))
        self.assertIn("Your balance cannot pay", str(e))
        self.assertIsNone(SEEN[0]["headers"].get("Microworker-Strict"))

    def test_retries_429_even_for_post(self):
        QUEUE.extend([reply(429, {"error": "rate_limit_exceeded"}, {"Retry-After": "0"}), reply(200, {"ok": True, "escrow_minor": 1412})])
        self.assertEqual(self.client().fund_task(5)["escrow_minor"], 1412)
        self.assertEqual(len(SEEN), 2)

    def test_gives_up_on_long_retry_after(self):
        QUEUE.append(reply(429, {"error": "rate_limit_exceeded"}, {"Retry-After": "120"}))
        with self.assertRaises(MicroworkerError) as ctx:
            self.client(max_retry_delay=1).get_me()
        self.assertEqual(ctx.exception.status, 429)
        self.assertEqual(len(SEEN), 1)

    def test_post_not_retried_on_500_get_is(self):
        QUEUE.append(reply(500, {"error": "internal_error"}))
        with self.assertRaises(MicroworkerError):
            self.client().create_task({"title": "Title ok", "instructions": "Long enough text", "reward_minor": 5, "slots_total": 1})
        self.assertEqual(len(SEEN), 1)
        SEEN.clear()
        QUEUE.extend([reply(503, {"error": "api_unavailable"}), reply(200, {"rows": [], "total": 0})])
        self.client().list_tasks()
        self.assertEqual(len(SEEN), 2)

    def test_retry_non_idempotent(self):
        QUEUE.extend([reply(502, {}), reply(200, {"ok": True})])
        self.client(retry_non_idempotent=True).reject_submission(8, {"rejection_reason": "Proof does not show the profile"})
        self.assertEqual(len(SEEN), 2)
        self.assertEqual(json.loads(SEEN[1]["body"]), {"rejection_reason": "Proof does not show the profile"})

    def test_connection_error(self):
        mw = Microworker("k", base_url="http://127.0.0.1:1/api/v1", max_retries=0, timeout=3)
        with self.assertRaises(MicroworkerConnectionError):
            mw.get_me()

    def test_proof_download(self):
        QUEUE.append(reply(200, raw=b"\x89PNG", ctype="image/png"))
        f = self.client().get_proof_file("9c2e.png")
        self.assertEqual((f.data, f.content_type), (b"\x89PNG", "image/png"))
        self.assertEqual(SEEN[0]["path"], "/api/v1/proofs/9c2e.png")

    def test_media_multipart(self):
        QUEUE.append(reply(201, {"ok": True, "media": [{"id": 1}, {"id": 2}]}))
        media = self.client().upload_task_media(31, [MediaFile(b"\x01\x02", "where-to-tap.png", "image/png"), ("done.png", b"\x03", "image/png")], step_index=[0, None])
        self.assertEqual(len(media), 2)
        r = SEEN[0]
        self.assertTrue(r["headers"]["Content-Type"].startswith("multipart/form-data; boundary="))
        text = r["body"].decode("latin1")
        self.assertEqual(text.count('name="media"; filename="'), 2)
        self.assertIn('name="step_index"\r\n\r\n0\r\n', text)
        self.assertIn('filename="where-to-tap.png"\r\nContent-Type: image/png', text)

    def test_iterate_tasks(self):
        QUEUE.extend([reply(200, {"rows": [{"id": 3}, {"id": 2}], "total": 3}), reply(200, {"rows": [{"id": 1}], "total": 3})])
        self.assertEqual([t["id"] for t in self.client().iterate_tasks(page_size=2)], [3, 2, 1])
        self.assertEqual(SEEN[1]["path"], "/api/v1/tasks?page=2&pageSize=2")

    def test_actions(self):
        QUEUE.extend([reply(200, {"ok": True}), reply(200, {"ok": True}), reply(200, {"ok": True, "refunded_minor": 900})])
        mw = self.client()
        mw.pause_task(7)
        mw.resume_task(7)
        self.assertEqual(mw.cancel_task(7)["refunded_minor"], 900)
        self.assertEqual([json.loads(s["body"])["action"] for s in SEEN], ["pause", "unpause", "cancel"])


SECRET = "whsec_" + "x" * 43
BODY = json.dumps({"id": "evt_1", "type": "submission.created", "created": 1760000000, "data": {"submission": {"id": 5, "task_id": 9}}})
NOW = 1760000000


def header(t, body=BODY, secret=SECRET):
    sig = hmac.new(secret.encode(), f"{t}.{body}".encode(), hashlib.sha256).hexdigest()
    return f"t={t},v1={sig}"


class WebhookTests(unittest.TestCase):
    def test_valid(self):
        ev = verify_webhook(BODY, header(NOW), SECRET, 300, NOW + 10)
        self.assertEqual(ev["data"]["submission"]["task_id"], 9)
        self.assertEqual(verify_webhook(BODY.encode(), header(NOW), SECRET, 300, NOW)["id"], "evt_1")
        self.assertEqual(compute_signature(SECRET, NOW, BODY), header(NOW).split("v1=")[1])

    def test_invalid(self):
        cases = [
            lambda: verify_webhook(BODY.replace('"id": 5', '"id": 6'), header(NOW), SECRET, 300, NOW),
            lambda: verify_webhook(BODY, header(NOW, secret="whsec_other"), SECRET, 300, NOW),
            lambda: verify_webhook(BODY, header(NOW), SECRET, 300, NOW + 301),
            lambda: verify_webhook(BODY, "v1=abc", SECRET, 300, NOW),
            lambda: verify_webhook(BODY, None, SECRET),
            lambda: verify_webhook(BODY, header(NOW), "", 300, NOW),
        ]
        for case in cases:
            with self.assertRaises(WebhookSignatureError):
                case()


if __name__ == "__main__":
    unittest.main()
