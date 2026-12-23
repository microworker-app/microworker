"""Typed shapes of the Microworker API v1 (https://microworker.app/api/v1/openapi.json).

Money is always integer cents (``*_minor``). Request bodies are plain dicts; these TypedDicts are
for editors and type checkers only.
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional

try:  # Python 3.8+: TypedDict lives in typing; Literal too.
    from typing import Literal, TypedDict
except ImportError:  # pragma: no cover
    from typing_extensions import Literal, TypedDict  # type: ignore

ProofType = Literal["screenshot", "text", "url", "file", "code"]
Device = Literal["android", "ios", "desktop", "windows", "mac"]
Audience = Literal["everyone", "my_workers", "project"]
TaskStatus = Literal["draft", "open", "paused", "completed", "cancelled", "expired"]
SubmissionStatus = Literal["claimed", "pending", "approved", "rejected", "auto_approved"]
WebhookEventType = Literal["submission.created", "submission.approved", "submission.rejected", "task.completed"]


class _ProofRequired(TypedDict):
    type: ProofType


class ProofRequirement(_ProofRequired, total=False):
    note: str
    must_show: str
    answer: str  # `code` only; write-only, never returned


class TargetProfile(TypedDict, total=False):
    languages: List[Dict[str, str]]
    skills: List[str]
    wants: List[str]
    game_platforms: List[str]
    apps: List[str]
    channel: Optional[Dict[str, Any]]


class _TaskCreateRequired(TypedDict):
    title: str
    instructions: str
    reward_minor: int
    slots_total: int


class TaskCreate(_TaskCreateRequired, total=False):
    category_id: int
    proofs: List[ProofRequirement]
    auto_approve_hours: int
    target_countries: List[str]
    target_devices: List[Device]
    audience: Audience
    hiring: bool
    project_id: int
    backup_hours: int
    max_per_country: Optional[int]
    target_profile: Optional[TargetProfile]
    verify_method: Literal["telegram_join", "postback"]
    verify_target: str
    expires_at: str


class TaskUpdate(TypedDict, total=False):
    title: str
    instructions: str
    proofs: List[ProofRequirement]
    category_id: Optional[int]
    target_countries: Optional[List[str]]
    target_devices: Optional[List[Device]]
    audience: Audience
    hiring: bool
    project_id: Optional[int]
    backup_hours: int
    max_per_country: Optional[int]
    target_profile: Optional[TargetProfile]
    action: Literal["pause", "unpause", "cancel"]


class TaskCreated(TypedDict, total=False):
    id: int
    budget_minor: int
    fee_minor: int
    total_minor: int
    target_countries: List[str]
    proofs: List[ProofRequirement]
    media: List[Dict[str, Any]]


class TaskSummary(TypedDict, total=False):
    id: int
    title: str
    status: TaskStatus
    moderation_status: str
    reward_minor: int
    slots_total: int
    slots_filled: int
    slots_taken: int
    budget_minor: int
    fee_minor: int
    escrow_minor: int
    pending_count: int
    held_count: int
    created_at: str
    funded_at: Optional[str]


class TaskList(TypedDict, total=False):
    rows: List[TaskSummary]
    total: int
    page: int
    pageSize: int


class Submission(TypedDict, total=False):
    id: int
    worker_id: int
    worker_name: str
    worker_username: Optional[str]
    status: SubmissionStatus
    proof_text: Optional[str]
    proof_url: Optional[str]
    screenshot_paths: List[str]
    reward_minor: int
    rejection_reason: Optional[str]
    submitted_at: Optional[str]
    check_status: Optional[str]
    check_flags: List[Dict[str, Any]]
    auto_pay_at: Optional[str]
    time_on_task_sec: Optional[int]


class Webhook(TypedDict, total=False):
    id: int
    url: str
    events: List[str]
    created_at: str
    disabled_at: Optional[str]
    consecutive_failures: int


class WebhookCreated(Webhook, total=False):
    secret: str  # whsec_… — shown only in this answer


class ConversionResult(TypedDict, total=False):
    ok: bool
    submission_id: int
    status: str
    paid_minor: int
    already: bool
    task_completed: bool


class PriceGuide(TypedDict, total=False):
    model: str
    kind: str
    kinds: List[str]
    recommended_minor: int
    low_minor: int
    high_minor: int
    minutes: int
    floor_minor: int
    confidence: Literal["high", "low"]
    reasons: List[Dict[str, Any]]
