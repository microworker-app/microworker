"""The Microworker API client (stdlib only)."""
from __future__ import annotations

import json
import random
import socket
import time
import uuid
from dataclasses import dataclass
from email.utils import parsedate_to_datetime
from typing import Any, Dict, Iterator, List, Mapping, Optional, Sequence, Tuple, Union
from urllib import error as urlerror
from urllib import parse, request as urlrequest

from ._generated import OPERATIONS, _Operations
from .errors import MicroworkerConnectionError, MicroworkerError

__version__ = "1.0.0"
DEFAULT_BASE_URL = "https://microworker.app/api/v1"
_IDEMPOTENT = {"GET", "HEAD", "DELETE", "OPTIONS"}


@dataclass
class MediaFile:
    """A file for :meth:`Microworker.add_task_media`."""

    data: bytes
    filename: str
    content_type: str = "application/octet-stream"


@dataclass
class ProofFile:
    """A downloaded proof screenshot."""

    data: bytes
    content_type: Optional[str]


def _seg(value: Union[int, str]) -> str:
    return parse.quote(str(value), safe="")


class Microworker(_Operations):
    """Client for https://microworker.app/api/v1. Every operation of the API's OpenAPI document is a method
    (``_generated.py``, the operationId in snake_case: ``create_task``, ``fund_task``, ``reject_submission`` …);
    a few helpers are added here.

    >>> mw = Microworker(os.environ["MW_KEY"])
    >>> body = {"title": "Visit our site", "instructions": "1. Open https://example.com\\n2. Send a screenshot",
    ...         "proofs": [{"type": "screenshot", "note": "The home page"}], "reward_minor": 5, "slots_total": 20, "fund": True}
    >>> mw.create_task({**body, "dry_run": True})   # checks everything, charges nothing
    >>> task = mw.create_task(body)                 # posts and pays for it

    :param api_key: an API key from https://microworker.app/developers/ (``mwk_…``). Server-side only.
    :param timeout: per-attempt timeout in seconds (default 30).
    :param max_retries: extra attempts after the first (default 2).
    :param retry_non_idempotent: also retry POST/PATCH after a network failure or a 5xx. Off by
        default, because a request that reached the server may have been carried out. 429 is
        always retried: the rate limiter answers before anything happens.
    :param max_retry_delay: the longest Retry-After wait (seconds) accepted before giving up.
    :param strict: send ``Microworker-Strict: true`` (default True): a field the API does not take is refused
        (400 ``validation_failed`` with ``unknown_fields``) before anything is done, instead of being ignored.
    """

    def __init__(
        self,
        api_key: str,
        *,
        base_url: str = DEFAULT_BASE_URL,
        timeout: float = 30.0,
        max_retries: int = 2,
        retry_non_idempotent: bool = False,
        max_retry_delay: float = 60.0,
        strict: bool = True,
        user_agent: Optional[str] = None,
    ) -> None:
        if not api_key:
            raise ValueError("Microworker: an api_key is required")
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.max_retries = max(0, max_retries)
        self.retry_non_idempotent = retry_non_idempotent
        self.max_retry_delay = max_retry_delay
        self.strict = strict
        self.user_agent = f"microworker-python/{__version__}" + (f" {user_agent}" if user_agent else "")

    # ── Helpers ─────────────────────────────────────────────────────────────────────────────

    def pause_task(self, task_id: int) -> Dict[str, Any]:
        """Pause a live task (update_task with action "pause")."""
        return self.update_task(task_id, {"action": "pause"})

    def resume_task(self, task_id: int) -> Dict[str, Any]:
        """Resume a paused task (update_task with action "unpause")."""
        return self.update_task(task_id, {"action": "unpause"})

    def cancel_task(self, task_id: int) -> Dict[str, Any]:
        """Cancel a task; what is left in it comes back to your balance (update_task with action "cancel")."""
        return self.update_task(task_id, {"action": "cancel"})

    def iterate_tasks(self, status: Optional[str] = None, page_size: int = 100) -> Iterator[Dict[str, Any]]:
        """Every task, page by page (list_tasks under the hood)."""
        page = 1
        while True:
            out = self.list_tasks(status=status, page=page, page_size=page_size)
            rows = out.get("rows", [])
            for row in rows:
                yield row
            if len(rows) < page_size or page * page_size >= out.get("total", 0):
                return
            page += 1

    def iterate_submissions(self, **query: Any) -> Iterator[Dict[str, Any]]:
        """Every proof on every task, following ``next_cursor`` (list_all_submissions under the hood)."""
        cursor = None
        while True:
            out = self.list_all_submissions(**query, cursor=cursor)
            for row in out.get("rows", []):
                yield row
            cursor = out.get("next_cursor")
            if not cursor:
                return

    def upload_task_media(
        self,
        task_id: int,
        files: Sequence[Union[MediaFile, Tuple[str, bytes, str]]],
        step_index: Optional[Sequence[Optional[int]]] = None,
    ) -> Dict[str, Any]:
        """Attach pictures or video to a draft. ``step_index[i]`` (0-based) is the instruction step
        file ``i`` belongs to; omit it, or use None for a file, to attach it to the whole posting.
        Files are :class:`MediaFile` or ``(filename, data, content_type)`` tuples (add_task_media, multipart built for you)."""
        if not files:
            raise ValueError("upload_task_media: no files")
        parts: List[Tuple[str, Optional[str], Optional[str], bytes]] = []
        for i, f in enumerate(files):
            if isinstance(f, MediaFile):
                name, data, ctype = f.filename, f.data, f.content_type
            else:
                name, data, ctype = f
            parts.append(("media", name, ctype or "application/octet-stream", bytes(data)))
            if step_index is not None:
                value = step_index[i] if i < len(step_index) else None
                parts.append(("step_index", None, None, b"" if value is None else str(value).encode()))
        return self.add_task_media(task_id, parts)

    # ── Transport ───────────────────────────────────────────────────────────────────────────

    def request(
        self,
        method: str,
        path: str,
        *,
        query: Optional[Mapping[str, Any]] = None,
        json_body: Optional[Any] = None,
        multipart: Optional[List[Tuple[str, Optional[str], Optional[str], bytes]]] = None,
        raw: bool = False,
        no_key: bool = False,
    ) -> Any:
        """Send one request to any v1 path. Every generated method goes through it; available for new endpoints."""
        url = self.base_url + path
        params = [(k, str(v).lower() if isinstance(v, bool) else str(v)) for k, v in (query or {}).items() if v is not None]
        if params:
            url += "?" + parse.urlencode(params)
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Accept": "*/*" if raw else "application/json",
            "User-Agent": self.user_agent,
        }
        if self.strict:
            headers["Microworker-Strict"] = "true"
        data: Optional[bytes] = None
        if multipart is not None:
            boundary = "----microworker" + uuid.uuid4().hex
            data = _encode_multipart(multipart, boundary)
            headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
        elif json_body is not None:
            data = json.dumps(json_body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        elif method in ("POST", "PUT", "PATCH"):
            data = b""
        retry_on_failure = method in _IDEMPOTENT or self.retry_non_idempotent

        attempt = 0
        while True:
            last = attempt >= self.max_retries
            req = urlrequest.Request(url, data=data, method=method, headers=headers)
            try:
                with urlrequest.urlopen(req, timeout=self.timeout) as resp:
                    payload = resp.read()
                    if raw:
                        return ProofFile(data=payload, content_type=resp.headers.get("Content-Type"))
                    return json.loads(payload.decode("utf-8")) if payload else {}
            except urlerror.HTTPError as exc:
                status = exc.code
                payload = exc.read() if hasattr(exc, "read") else b""
                retryable = status == 429 or (status >= 500 and retry_on_failure)
                if retryable and not last:
                    wait = self._retry_delay(exc.headers, status, attempt)
                    if wait is not None:
                        time.sleep(wait)
                        attempt += 1
                        continue
                raise _to_error(status, payload, exc.headers.get("Microworker-Request-Id") if exc.headers else None) from None
            except (urlerror.URLError, socket.timeout, ConnectionError, TimeoutError) as exc:
                if retry_on_failure and not last:
                    time.sleep(self._backoff(attempt))
                    attempt += 1
                    continue
                reason = getattr(exc, "reason", exc)
                raise MicroworkerConnectionError(f"Request failed: {reason}") from exc

    def _request(self, method: str, path: str, **kwargs: Any) -> Any:
        return self.request(method, path, **kwargs)

    def _backoff(self, attempt: int) -> float:
        base = min(8.0, 0.5 * (2 ** attempt))
        return base / 2 + random.random() * (base / 2)

    def _retry_delay(self, headers: Any, status: int, attempt: int) -> Optional[float]:
        wait: Optional[float] = None
        retry_after = headers.get("Retry-After") if headers else None
        if retry_after:
            try:
                wait = float(retry_after)
            except ValueError:
                try:
                    when = parsedate_to_datetime(retry_after)
                    wait = max(0.0, when.timestamp() - time.time())
                except (TypeError, ValueError):
                    wait = None
        if wait is None and status == 429 and headers:
            try:
                wait = float(headers.get("RateLimit-Reset"))
            except (TypeError, ValueError):
                wait = None
        if wait is None:
            wait = self._backoff(attempt)
        return None if wait > self.max_retry_delay else wait


def _to_error(status: int, payload: bytes, request_id: Optional[str] = None) -> MicroworkerError:
    try:
        body = json.loads(payload.decode("utf-8")) if payload else {}
        if not isinstance(body, dict):
            body = {"message": str(body)[:500]}
    except ValueError:
        body = {"message": payload[:500].decode("utf-8", "replace")}
    code = body.get("error") if isinstance(body.get("error"), str) else f"http_{status}"
    return MicroworkerError(status, code, body, request_id)


def _encode_multipart(parts: List[Tuple[str, Optional[str], Optional[str], bytes]], boundary: str) -> bytes:
    out = bytearray()
    for name, filename, ctype, data in parts:
        out += f"--{boundary}\r\n".encode()
        if filename is not None:
            safe = filename.replace('"', "%22").replace("\r", "").replace("\n", "")
            out += f'Content-Disposition: form-data; name="{name}"; filename="{safe}"\r\n'.encode()
            out += f"Content-Type: {ctype or 'application/octet-stream'}\r\n\r\n".encode()
        else:
            out += f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode()
        out += data + b"\r\n"
    out += f"--{boundary}--\r\n".encode()
    return bytes(out)
