"""Receive Microworker webhooks with the standard library only. Python 3.9+.

    MW_WEBHOOK_SECRET=whsec_… python webhook_server.py

Register the public https address with POST /webhooks; POST /webhooks/{id}/test sends a signed sample.
"""
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer

from microworker import WebhookSignatureError, verify_webhook


class Hook(BaseHTTPRequestHandler):
    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length", 0)))  # the RAW body, as received
        try:
            event = verify_webhook(raw, self.headers.get("Microworker-Signature"), os.environ["MW_WEBHOOK_SECRET"])
        except WebhookSignatureError:
            self.send_response(401)
            self.end_headers()
            return
        print(event["type"], json.dumps(event["data"]))
        self.send_response(200)  # any 2xx acknowledges; anything else is retried for about two days
        self.end_headers()


HTTPServer(("", 8080), Hook).serve_forever()
