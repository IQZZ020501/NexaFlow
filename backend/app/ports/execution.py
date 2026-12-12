"""Private execution capability; callers never select images or sandbox IDs."""

from collections.abc import Awaitable, Callable, Sequence
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Protocol

if TYPE_CHECKING:
    from app.infra.config.settings import Settings


class ExecutionError(RuntimeError):
    pass


class ExecutionNotStarted(ExecutionError):
    """Nothing ran: the request failed before the sandbox command started."""


class ExecutionNetworkDenied(ExecutionNotStarted):
    """An administrator explicitly denied a required sandbox domain."""


class ExecutionOutcomeUnknown(ExecutionError):
    """The command may have run, but its result could not be confirmed."""


class ExecutionBusy(ExecutionNotStarted):
    """Sandbox capacity is exhausted; the same request may be retried later."""

    def __init__(
        self,
        message: str,
        *,
        reason: str = "environment_owned",
        resources: dict | None = None,
    ):
        super().__init__(message)
        self.reason = reason
        self.resources = resources or {}


@dataclass
class ExecutionAttempt:
    """Shared with the caller so an outer timeout retains dispatch evidence."""

    unconfirmed: bool = False


@dataclass(frozen=True)
class ExecutionScope:
    workspace_id: str
    invocation_id: str
    run_id: str | None = None
    worker_task_id: str | None = None
    attempt: ExecutionAttempt = field(default_factory=ExecutionAttempt, compare=False)
    on_log: Callable[[str], Awaitable[None]] | None = field(default=None, compare=False, repr=False)
    deliver_cli_credentials: Callable[[dict], Awaitable[dict]] | None = field(
        default=None, compare=False, repr=False
    )
    on_cli_login: Callable[[str], None] | None = field(
        default=None, compare=False, repr=False
    )


execution_scope: ContextVar[ExecutionScope | None] = ContextVar(
    "execution_scope", default=None
)


@dataclass(frozen=True)
class WorkspaceImport:
    """Authorized immutable versions. Load bytes only for missing guest paths."""

    files: list[tuple[str, str, int]]  # version ID, relative path, byte size
    load: Callable[[list[str]], Awaitable[dict[str, bytes]]]
    project_id: str | None = None
    role: str | None = None


class ExecutionPlatform(Protocol):
    async def execute(
        self,
        request: dict[str, Any],
        *,
        timeout_seconds: float,
        max_output_bytes: int,
        imports: Sequence[WorkspaceImport] = (),
    ) -> dict[str, Any]: ...

    async def close_session(self, workspace_id: str, run_id: str) -> None: ...

    async def reclaim_sessions(self) -> None: ...

    async def read_session_file(
        self, workspace_id: str, run_id: str, path: str, max_bytes: int
    ) -> bytes: ...


def build_execution_platform(settings: "Settings") -> ExecutionPlatform:
    if settings.opensandbox_hosts:
        from app.adapters.execution.placement import PlacedExecution

        return PlacedExecution(settings)
    from app.adapters.execution.opensandbox import OpenSandboxExecution

    return OpenSandboxExecution(settings)


async def verify_execution_hosts(settings: "Settings") -> None:
    """Verify an explicitly configured production host catalog before serving."""
    if settings.environment != "production" or not settings.opensandbox_hosts:
        return
    from app.adapters.execution.availability import verify_execution_hosts as verify

    await verify(settings)


async def close_execution_session(
    settings: "Settings",
    workspace_id: str,
    run_id: str,
) -> None:
    if not settings.execution_enabled:
        return
    await build_execution_platform(settings).close_session(workspace_id, run_id)
