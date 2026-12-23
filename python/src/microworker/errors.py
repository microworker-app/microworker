"""Errors raised by the Microworker client."""
from __future__ import annotations

from typing import Any, Dict, List, Optional


class MicroworkerError(Exception):
    """An error answer from the Microworker API.

    ``code`` is the API's stable machine-readable ``error`` string (``insufficient_balance``,
    ``invalid_task_state``, ``rate_limit_exceeded`` …): branch on it. ``api_message`` is the API's own
    sentence (what happened and what to do), ``docs_url`` that code's page, ``request_id`` the request's id
    (quote it to support) and ``fields`` which fields were wrong. ``status`` is the HTTP status and ``body``
    the whole parsed answer (``issues``, ``required``, ``min_minor`` …).
    """

    def __init__(self, status: int, code: str, body: Optional[Dict[str, Any]] = None, request_id: Optional[str] = None) -> None:
        self.body: Dict[str, Any] = body or {}
        said = self.body.get("message")
        self.api_message: Optional[str] = said if isinstance(said, str) else None
        super().__init__(f"Microworker API {status}: {code}" + (f" — {self.api_message}" if self.api_message else ""))
        self.status = status
        self.code = code
        rid = request_id or self.body.get("request_id")
        self.request_id: Optional[str] = rid if isinstance(rid, str) else None
        docs = self.body.get("docs_url")
        self.docs_url: Optional[str] = docs if isinstance(docs, str) else None
        fields = self.body.get("fields")
        self.fields: Optional[List[Any]] = fields if isinstance(fields, list) else None
        issues = self.body.get("issues")
        self.issues: Optional[List[Any]] = issues if isinstance(issues, list) else None


class MicroworkerConnectionError(Exception):
    """The request never got an answer (network failure, DNS, or the client's own timeout)."""


class WebhookSignatureError(Exception):
    """A webhook request failed verification. Do not process its body."""
