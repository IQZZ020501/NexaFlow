"""Bounded retries for explicit, transient provider rejections."""

import math
import random

from app.ports.llm import ModelProviderStatusError

MAX_MODEL_ATTEMPTS = 3
MAX_RETRY_AFTER_SECONDS = 10
_RETRYABLE_STATUSES = frozenset({429, 500, 502, 503, 504, 529})


def model_retry_delay(error: ModelProviderStatusError, attempt: int) -> float | None:
    if attempt >= MAX_MODEL_ATTEMPTS or error.status_code not in _RETRYABLE_STATUSES:
        return None
    delay = random.uniform(0.5, 1.0) * (2 ** (attempt - 1))
    retry_after = error.retry_after
    if retry_after is not None and math.isfinite(retry_after) and retry_after >= 0:
        # Never retry earlier than the provider requested. Long cooldowns are
        # returned to the caller rather than occupying a Run indefinitely.
        if retry_after > MAX_RETRY_AFTER_SECONDS:
            return None
        delay = max(delay, retry_after)
    return delay
