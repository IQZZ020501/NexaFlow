"""Identify the durable delivery authorizing each model request."""

from contextvars import ContextVar
from dataclasses import dataclass


@dataclass(frozen=True)
class ModelRunScope:
    run_id: str
    worker_task_id: str


model_run_scope: ContextVar[ModelRunScope | None] = ContextVar(
    "model_run_scope", default=None
)
