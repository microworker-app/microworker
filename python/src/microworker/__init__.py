"""Official Python client for the Microworker.app API — https://microworker.app/developers/"""
from ._client import DEFAULT_BASE_URL, OPERATIONS, MediaFile, Microworker, ProofFile, __version__
from .errors import MicroworkerConnectionError, MicroworkerError, WebhookSignatureError
from .webhooks import compute_signature, verify_webhook

__all__ = [
    "Microworker",
    "MediaFile",
    "ProofFile",
    "MicroworkerError",
    "MicroworkerConnectionError",
    "WebhookSignatureError",
    "verify_webhook",
    "compute_signature",
    "DEFAULT_BASE_URL",
    "OPERATIONS",
    "__version__",
]
