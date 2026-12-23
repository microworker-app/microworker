"""Webhook signature verification.

Microworker signs every delivery with ``Microworker-Signature: t=<unix seconds>,v1=<hex>``, where
the hex is HMAC-SHA256 of ``"<t>.<raw body>"`` keyed with the endpoint's ``whsec_…`` secret.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import re
import time
from typing import Any, Dict, Optional, Union

from .errors import WebhookSignatureError

Body = Union[str, bytes, bytearray, memoryview]
_HEX64 = re.compile(r"^[0-9a-fA-F]{64}$")


def _text(body: Body) -> str:
    if isinstance(body, str):
        return body
    return bytes(body).decode("utf-8")


def compute_signature(secret: str, timestamp: Union[int, str], body: Body) -> str:
    """The HMAC Microworker sends: hex SHA-256 of "<timestamp>.<raw body>"."""
    message = f"{timestamp}.{_text(body)}".encode("utf-8")
    return hmac.new(secret.encode("utf-8"), message, hashlib.sha256).hexdigest()


def verify_webhook(
    body: Body,
    header: Optional[str],
    secret: str,
    tolerance: int = 300,
    now: Optional[int] = None,
) -> Dict[str, Any]:
    """Verify a webhook request and return its parsed event.

    :param body: the RAW request body exactly as received (``request.get_data()`` in Flask,
        ``await request.body()`` in FastAPI) — not a re-serialized object.
    :param header: the ``Microworker-Signature`` header.
    :param secret: the endpoint's ``whsec_…`` secret, shown once when you created the webhook.
    :param tolerance: reject a timestamp further than this many seconds from now (default 300).
    :raises WebhookSignatureError: missing, malformed, stale or non-matching signature.
    """
    if not secret:
        raise WebhookSignatureError("No webhook secret configured")
    if not header:
        raise WebhookSignatureError("Missing Microworker-Signature header")
    timestamp: Optional[int] = None
    candidates = []
    for part in header.split(","):
        key, sep, value = part.partition("=")
        if not sep:
            continue
        key, value = key.strip(), value.strip()
        if key == "t" and value.isdigit():
            timestamp = int(value)
        elif key == "v1" and _HEX64.match(value):
            candidates.append(value.lower())
    if timestamp is None or not candidates:
        raise WebhookSignatureError("Malformed Microworker-Signature header")
    current = int(time.time()) if now is None else now
    if tolerance > 0 and abs(current - timestamp) > tolerance:
        raise WebhookSignatureError("Webhook timestamp is outside the tolerance")
    expected = compute_signature(secret, timestamp, body)
    if not any(hmac.compare_digest(expected, c) for c in candidates):
        raise WebhookSignatureError("Webhook signature does not match")
    try:
        return json.loads(_text(body))
    except ValueError as exc:
        raise WebhookSignatureError("Webhook body is not valid JSON") from exc
