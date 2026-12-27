"""OpenSandbox lifecycle, bounded I/O and cancellation in one private adapter."""

import asyncio
import hashlib
import json
import logging
import re
from collections.abc import Hashable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from urllib.parse import quote, urlparse
from uuid import uuid4
from weakref import WeakValueDictionary

import httpx
from opensandbox import Sandbox
from opensandbox.config import ConnectionConfig
from opensandbox.exceptions import SandboxApiException
from opensandbox.models import NetworkPolicy, NetworkRule
from opensandbox.models.execd import RunCommandOpts
from opensandbox.transport import RetryPolicy

from app.adapters.execution import lifecycle, pool
from app.adapters.execution.capacity import CapacityScope, SandboxCapacity
from app.adapters.execution.cli_cache import run_cached
from app.adapters.execution.image import image_request
from app.adapters.execution.resources import RESOURCES, request_profile
from app.adapters.execution.staging import (
    WorkspaceImportRejected,
    import_workspace,
    prepare_restore,
)
from app.adapters.execution.transport import encode_request, run_request
from app.entities.execution import ExecutionPlacement
from app.infra.config.settings import Settings
from app.infra.execution.network import (
    DENIED_NETWORKS,
    command_domains,
    egress_decision,
    validate_egress_domain,
)
from app.infra.execution.placement import host_fingerprint
from app.infra.execution.profile import execution_profile
from app.infra.execution.sessions import SessionStore
from app.infra.http_clients import (
    BorrowedAsyncHTTPTransport,
    shared_async_http_resource,
    stateless_cookie_jar,
)
from app.infra.observability.logger import log_event
from app.ports.execution import (
    ExecutionBusy,
    ExecutionError,
    ExecutionNetworkDenied,
    ExecutionNotStarted,
    ExecutionOutcomeUnknown,
    execution_scope,
)

logger = logging.getLogger(__name__)
# Cold guest creation and cleanup happen inside the caller's budget.
DEADLINE_OVERHEAD_SECONDS = 15.0
MAX_METADATA_LABEL_LENGTH = 63
_INVALID_METADATA_LABEL_CHARS = re.compile(r"[^A-Za-z0-9._-]+")
_UNAVAILABLE = "OpenSandbox execution is unavailable or failed."


def _sandbox_transport() -> BorrowedAsyncHTTPTransport:
    return BorrowedAsyncHTTPTransport(
        "opensandbox-transport", lambda: httpx.AsyncHTTPTransport(trust_env=False)
    )


def _sandbox_http_client() -> httpx.AsyncClient:
    return shared_async_http_resource(
        "opensandbox-client",
        lambda: httpx.AsyncClient(
            transport=_sandbox_transport(),
            cookies=stateless_cookie_jar(),
            trust_env=False,
            follow_redirects=False,
        ),
    )


async def _create_guest(image: str, *, timeout: timedelta, **options) -> Sandbox:
    loop = asyncio.get_running_loop()
    started = loop.time()
    try:
        return await Sandbox.create(image, timeout=timeout, **options)
    except SandboxApiException as exc:
        # OpenSandbox starts the egress sidecar before creating the
        # workload container. Only this response confirms no guest started.
        # A fresh create allocates new ports under the same capacity slot.
        if (
            exc.status_code != 500
            or exc.error.code != "DOCKER::SANDBOX_START_FAILED"
            or exc.error.message != "Egress sidecar container failed to start."
        ):
            raise
        remaining = timeout - timedelta(seconds=loop.time() - started)
        # The server requires a minimum 60-second native TTL. Never extend
        # the reservation or the enclosing execution deadline to fit a retry.
        if remaining < timedelta(seconds=60):
            raise
    return await Sandbox.create(image, timeout=remaining, **options)


def _metadata_label(value: str) -> str:
    if (
        0 < len(value) <= MAX_METADATA_LABEL_LENGTH
        and value[0].isascii()
        and value[0].isalnum()
        and value[-1].isascii()
        and value[-1].isalnum()
        and _INVALID_METADATA_LABEL_CHARS.search(value) is None
    ):
        return value
    normalized = _INVALID_METADATA_LABEL_CHARS.sub("-", value).strip("._-")
    digest = hashlib.sha256(value.encode()).hexdigest()[:12]
    prefix_length = MAX_METADATA_LABEL_LENGTH - len(digest) - 1
    prefix = normalized[:prefix_length].rstrip("._-") or "value"
    return f"{prefix}-{digest}"


def _utc_time(value: datetime) -> datetime:
    return value.astimezone(UTC) if value.tzinfo else value.replace(tzinfo=UTC)


class _Session:
    """A Run-private sandbox and the immutable packages already staged in it."""

    def __init__(self, sandbox, expires_at) -> None:
        self.sandbox = sandbox
        self.expires_at = expires_at


@dataclass
class _RequestProgress:
    dispatched: bool = False
    response: dict | None = None


def _scope_for_execution(scope) -> CapacityScope:
    """Capacity scope for a request that has no durable session yet."""
    workspace_id = getattr(scope, "workspace_id", None)
    return CapacityScope(workspace_key=workspace_id or None)


class OpenSandboxExecution:
    _sessions: dict[str, _Session] = {}
    _session_locks: WeakValueDictionary[tuple[Hashable, ...], asyncio.Lock] = (
        WeakValueDictionary()
    )
    _capacity_slots: dict[str, str] = {}
    _scope_slots: dict[str, CapacityScope] = {}

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.capacity = SandboxCapacity(settings)
        self.store = SessionStore()

    def _sandbox_key(self, sandbox_id):
        return (
            (host_fingerprint(self.settings), sandbox_id)
            if self.settings.opensandbox_hosts
            else sandbox_id
        )

    async def execute(self, request, *, timeout_seconds, max_output_bytes, imports=()):
        settings = self.settings
        if not settings.execution_enabled:
            raise ExecutionNotStarted(
                "OpenSandbox is not configured; local execution is disabled."
            )
        if "view_image" in request:
            if request.get("execution_session") != "agent_run":
                raise ExecutionNotStarted("Image viewing requires a Run.")
            request = image_request(request["view_image"])
        elif imports and ("command" not in request or not request.get("execution_session")):
            raise ExecutionNotStarted("File imports require a Run command.")
        await asyncio.to_thread(encode_request, request)
        # Creation, execution and cleanup share one budget. Without it a cold
        # guest plus a failed destroy can occupy the caller for far longer than
        # the requested timeout.
        # timeout_at uses the event loop's clock, which can have a different
        # origin from time.monotonic() under uvloop.
        deadline = (
            asyncio.get_running_loop().time()
            + timeout_seconds
            + DEADLINE_OVERHEAD_SECONDS
        )
        progress = _RequestProgress()
        try:
            async with asyncio.timeout_at(deadline):
                return await self._execute_request(
                    request, timeout_seconds, max_output_bytes, deadline, progress, imports
                )
        except Exception as exc:
            if progress.response is not None:
                # Session bookkeeping or cleanup cannot undo a confirmed result.
                return progress.response
            if progress.dispatched:
                raise ExecutionOutcomeUnknown(
                    "Execution command may have run, but its result could not be confirmed."
                ) from exc
            if isinstance(exc, TimeoutError):
                raise ExecutionNotStarted(
                    "Execution deadline expired before dispatch."
                ) from exc
            raise

    async def _execute_request(self, request, timeout, max_bytes, deadline, progress, imports):
        work_deadline = deadline - min(
            lifecycle.CLEANUP_TIMEOUT_SECONDS, DEADLINE_OVERHEAD_SECONDS
        )
        scope = execution_scope.get()
        sandbox = record = lock = None
        locked = False
        failed = True
        domains = []
        try:
            async with asyncio.timeout_at(work_deadline):
                await self._close_expired_handles()
                session_key = self._session_key(request, scope)
                if session_key is None:
                    domains = self._network_domains(request)
                    await self._require_network_policy(request, domains)
                    sandbox = await self._create_sandbox(
                        scope,
                        domains,
                        timeout,
                        persistent=False,
                        profile=request_profile(request),
                        deadline=deadline,
                    )
                    if "integration_cli" in request:

                        async def send_cli(job):
                            await self._require_network_policy(request, domains)
                            if job["action"] == "invoke":
                                if not scope or not scope.deliver_cli_credentials:
                                    raise ExecutionNotStarted("Missing integration authorization.")
                                credentials = await scope.deliver_cli_credentials(job)
                                job = {**job, "credentials": credentials}
                                job.pop("brand", None)
                            return await run_request(
                                self.store,
                                sandbox,
                                {**request, "integration_cli": job},
                                timeout,
                                max_bytes,
                                progress=progress,
                            )

                        response = await run_cached(
                            self.settings, sandbox, request["integration_cli"], send_cli
                        )
                    else:
                        response = await run_request(
                            self.store,
                            sandbox,
                            request,
                            timeout,
                            max_bytes,
                            progress=progress,
                        )
                else:
                    lock = self._session_locks.setdefault(session_key, asyncio.Lock())
                    await lock.acquire()
                    locked = True
                    record, run, reset, stale = await self.store.acquire(
                        self.settings, scope, timeout
                    )
                    if self._cached_environment(record, request) is None:
                        # Fail closed on disallowed egress before creating or
                        # connecting to a guest. Cached replays skip egress.
                        await self._require_network_policy(request, self._network_domains(request))

                    async def perform():
                        nonlocal sandbox, reset, domains
                        sandbox, reset = await self._connect_record(
                            record,
                            scope,
                            timeout,
                            reset,
                            run.resource_profile,
                            deadline=deadline,
                        )
                        if stale:
                            await self._stop_stale_processes(sandbox)
                        if not await self.store.current(record, scope):
                            raise ExecutionBusy("Run sandbox lease was lost.")
                        cached = self._cached_environment(record, request)
                        if cached is not None:
                            return cached
                        domains = self._network_domains(request)
                        await self._require_network_policy(request, domains)
                        await self._reconcile_egress(sandbox, domains)
                        if imports:
                            async def send(batch):
                                # Private imports never mark the model command dispatched.
                                return await self._execute_record(
                                    sandbox, record, batch, timeout, 4096, _RequestProgress()
                                )

                            await import_workspace(imports, record, send)
                            await self._require_network_policy(request, domains)
                        return await self._execute_record(
                            sandbox, record, request, timeout, max_bytes, progress
                        )

                    response = await self._fenced(record, scope, perform())
                    if reset:
                        response["workspace_reset"] = True
                progress.response = response
                failed = False
                return response
        except WorkspaceImportRejected:
            # No user command ran. Keep edits and retry any unstaged paths.
            failed = False
            raise
        finally:
            try:
                async with asyncio.timeout_at(deadline):
                    if record is not None:
                        try:
                            if failed and sandbox is not None:
                                # Only the current holder may destroy this guest.
                                await lifecycle.close_record(
                                    self, record, owned=True, deadline=deadline
                                )
                            elif sandbox is not None and domains:
                                # Leave time to fence a guest whose policy cannot
                                # be restored before the overall deadline.
                                revoke_deadline = deadline - min(
                                    1.0, DEADLINE_OVERHEAD_SECONDS / 10
                                )
                                try:
                                    async with asyncio.timeout_at(revoke_deadline):
                                        await self._revoke_egress(sandbox, domains)
                                except Exception:
                                    await lifecycle.close_record(
                                        self, record, owned=True, deadline=deadline
                                    )
                        finally:
                            await self.store.release(record)
                    elif sandbox is not None:
                        await lifecycle.destroy_sandbox(self, sandbox, deadline=deadline)
            except Exception:
                logger.warning(
                    "OpenSandbox cleanup deferred to reconciliation or native TTL"
                )
            finally:
                if locked:
                    lock.release()

    def _cached_environment(self, record, request) -> dict | None:
        shell = request.get("shell")
        if not isinstance(shell, dict):
            return None
        bootstrap_id = shell.get("bootstrap_id")
        if not isinstance(bootstrap_id, str) or not bootstrap_id:
            return None
        environment_key = f"{request.get('skill_environment', '')}:{bootstrap_id}"
        installed = record.environments.get(environment_key)
        expected = request.get("expected_environment_hash")
        if installed and (
            expected is None or expected == installed.get("environment_hash")
        ):
            return {
                "ok": True,
                "stdout": "",
                "stderr": "",
                "exit_code": 0,
                **installed,
            }
        return None

    async def _execute_record(
        self, sandbox, record, request, timeout, max_bytes, progress
    ):
        staged = set(record.staged_packages)
        request, restored_keys = prepare_restore(request, staged)
        if request is None:
            return {"ok": True, "exit_code": 0}
        shell = request.get("shell")
        environment_key = None
        if isinstance(shell, dict) and isinstance(shell.get("bootstrap_id"), str):
            environment_key = (
                f"{request.get('skill_environment', '')}:{shell['bootstrap_id']}"
            )
            cached = self._cached_environment(record, request)
            if cached is not None:
                return cached
        response = await run_request(
            self.store, sandbox,
            request,
            timeout,
            max_bytes,
            staged=staged,
            record=record,
            progress=progress,
        )
        if response.get("ok"):
            staged.update(restored_keys)
        environments = dict(record.environments)
        if environment_key and response.get("ok") and response.get("environment_hash"):
            environments[environment_key] = {
                key: response[key] for key in ("environment_hash", "environment_lock")
            }
        await self.store.publish(
            record,
            scope=execution_scope.get(),
            staged_packages=sorted(staged),
            environments=environments,
        )
        return response

    async def _connect_record(
        self,
        record,
        scope,
        timeout,
        reset=False,
        profile="standard",
        *,
        allow_create=True,
        deadline=None,
    ):
        if not record.sandbox_id and not allow_create:
            raise ExecutionNotStarted("Run sandbox no longer exists.")
        if record.creation_pending:
            # Keep the unknown guest accounted for, but do not repeatedly queue
            # commands that cannot recover this session before its native TTL.
            raise ExecutionNotStarted(
                "Previous sandbox creation could not be confirmed. "
                "Execution is unavailable for this Run; continue with other tools."
            )
        cached = self._sessions.get(record.id)
        sandbox = (
            cached.sandbox
            if cached and cached.sandbox.id == record.sandbox_id
            else None
        )
        if cached is not None and sandbox is None:
            await cached.sandbox.close()
        lifetime = max(
            1,
            (_utc_time(record.expires_at) - datetime.now(UTC)).total_seconds(),
        )
        if record.sandbox_id:
            try:
                if record.pause_requested:
                    await lifecycle.pause_or_resume(self, record, pause=False)
                    if sandbox is not None:
                        await sandbox.close()
                        sandbox = None
                if sandbox is None:
                    sandbox = await Sandbox.connect(
                        record.sandbox_id,
                        connection_config=self._connection_config(timeout),
                    )
                await sandbox.renew(timedelta(seconds=lifetime))
                if record.pause_requested:
                    await self.store.publish(record, scope=scope, pause_requested=False)
            except Exception as exc:
                # Do not turn a transient control-plane outage into a second guest.
                status = getattr(exc, "status_code", None) or getattr(
                    getattr(exc, "response", None), "status_code", None
                )
                if status != 404:
                    raise ExecutionNotStarted(_UNAVAILABLE) from exc
                if not allow_create and not await self.store.closing(
                    record, owned=True
                ):
                    raise ExecutionBusy("Run sandbox lease was lost.") from exc
                if sandbox is not None:
                    await sandbox.close()
                self._sessions.pop(record.id, None)
                self._capacity_slots.pop(self._sandbox_key(record.sandbox_id), None)
                self._scope_slots.pop(self._sandbox_key(record.sandbox_id), None)
                if not allow_create:
                    await lifecycle.record_closed(self, record)
                    raise ExecutionNotStarted("Run sandbox no longer exists.") from exc
                # A replacement reuses this session's reservation. Legacy slots
                # have a distinct token for each guest.
                if not record.capacity_reservation:
                    await self.capacity.release(
                        record.capacity_token, self._record_scope(record)
                    )
                sandbox = None
                reset = True
        if sandbox is None:
            sandbox = await self._create_sandbox(
                scope,
                [],
                timeout,
                persistent=True,
                lifetime=lifetime,
                profile=profile,
                capacity_scope=self._record_scope(record),
                session_id=record.id,
                record=record,
                deadline=deadline,
            )
            try:
                await self.store.publish(
                    record,
                    scope=scope,
                    sandbox_id=sandbox.id,
                    state="ready",
                    capacity_token=self._capacity_slots.get(
                        self._sandbox_key(sandbox.id)
                    ),
                    staged_packages=[],
                    environments={},
                    creation_pending=False,
                    pause_requested=False,
                    workspace_reset=reset,
                )
            except BaseException:
                await lifecycle.destroy_sandbox(self, sandbox, deadline=deadline)
                raise
        else:
            await self.capacity.renew(
                record.capacity_token, lifetime, self._record_scope(record)
            )
            if record.capacity_token:
                self._capacity_slots[self._sandbox_key(sandbox.id)] = (
                    record.capacity_token
                )
                self._scope_slots[self._sandbox_key(sandbox.id)] = self._record_scope(
                    record
                )
        self._sessions[record.id] = _Session(sandbox, record.expires_at)
        return sandbox, reset

    @staticmethod
    def _record_scope(record) -> CapacityScope:
        """Capacity scope of a durable session: its caller and its workspace."""
        return CapacityScope(
            consumer_key=record.consumer_key,
            workspace_key=record.workspace_id or None,
            reservation=record.capacity_reservation,
        )

    async def _close_expired_handles(self):
        now = datetime.now(UTC)
        for key, cached in list(self._sessions.items()):
            if _utc_time(cached.expires_at) <= now:
                self._sessions.pop(key, None)
                self._capacity_slots.pop(self._sandbox_key(cached.sandbox.id), None)
                self._scope_slots.pop(self._sandbox_key(cached.sandbox.id), None)
                await cached.sandbox.close()

    async def _fenced(self, record, scope, operation):
        async def watch():
            while True:
                await asyncio.sleep(2)
                if not await self.store.current(record, scope):
                    raise ExecutionBusy("Run sandbox lease was lost.")

        task = asyncio.create_task(operation)
        guard = asyncio.create_task(watch())
        try:
            done, _ = await asyncio.wait(
                (task, guard), return_when=asyncio.FIRST_COMPLETED
            )
            if guard in done:
                await guard
            response = await task
            if not await self.store.current(record, scope):
                raise ExecutionBusy("Run sandbox lease was lost.")
            return response
        finally:
            for pending in (task, guard):
                if not pending.done():
                    pending.cancel()
            await asyncio.gather(task, guard, return_exceptions=True)

    async def _stop_stale_processes(self, sandbox):
        result = await sandbox.commands.run(
            "/opt/nexaflow/.venv/bin/python -I /opt/nexaflow/command.py --stop-stale",
            opts=RunCommandOpts(timeout=timedelta(seconds=10), uid=0, gid=0),
        )
        if result.error or result.exit_code not in (None, 0):
            raise ExecutionError("Previous sandbox command could not be stopped.")

    async def _require_network_policy(self, request, domains):
        if not domains:
            return
        try:
            decision = egress_decision(await self.store.current_network_rules(), domains)
        except Exception as exc:
            raise ExecutionNotStarted("Sandbox network policy is unavailable.") from exc
        if decision == "deny":
            raise ExecutionNetworkDenied("Domain denied by the sandbox network policy.")
        if request.get("automatic_network_approval") and decision != "allow":
            raise ExecutionNotStarted("Network commands require interactive approval.")

    def _network_domains(self, request) -> list[str]:
        if "integration_cli" in request:
            from app.adapters.integrations.cli import network_domains

            return network_domains(request["integration_cli"])
        domains = request.get("network_domains", [])
        if "command" in request and domains:
            if request.get("execution_session") != "agent_run" or not request.get("approved_network_command"):
                raise ExecutionNotStarted("Network commands require interactive approval.")
            try:
                return command_domains(self.settings, domains)
            except ValueError as exc:
                raise ExecutionNotStarted(str(exc)) from exc
        if not isinstance(domains, list) or any(
            not isinstance(domain, str)
            or domain not in self.settings.opensandbox_egress_domains
            for domain in domains
        ):
            raise ExecutionNotStarted(
                "Execution egress exceeds the deployment allowlist."
            )
        try:
            for domain in domains:
                validate_egress_domain(domain)
        except ValueError as exc:
            raise ExecutionNotStarted(str(exc)) from exc
        return list(dict.fromkeys(domains))

    def _session_key(self, request, scope):
        if "integration_cli" in request and set(request) != {
            "integration_cli",
            "limits",
        }:
            raise ExecutionNotStarted("Integration CLIs require an isolated guest.")
        session_scope = request.get("execution_session")
        if session_scope is None:
            return None
        if session_scope != "agent_run" or scope is None or not scope.run_id:
            raise ExecutionNotStarted("Agent Run execution session is unavailable.")
        return (
            self.settings.opensandbox_url,
            self.settings.opensandbox_image,
            scope.workspace_id,
            scope.run_id,
        )

    def _lifetime_seconds(self, timeout_seconds, *, persistent) -> float:
        # Native TTL also reclaims executions after worker death or kill failure.
        return max(
            60,
            (
                self.settings.agent_run_timeout_seconds + 60
                if persistent
                else timeout_seconds + 60
            ),
        )

    def _connection_config(
        self,
        timeout_seconds,
        *,
        request_timeout_seconds: float | None = None,
    ):
        endpoint = urlparse(self.settings.opensandbox_url)
        effective_timeout = (
            request_timeout_seconds
            if request_timeout_seconds is not None
            else timeout_seconds + 30
        )
        return ConnectionConfig(
            domain=endpoint.netloc + endpoint.path.rstrip("/"),
            protocol=endpoint.scheme,
            api_key=self.settings.opensandbox_api_key,
            use_server_proxy=True,
            request_timeout=timedelta(seconds=effective_timeout),
            retry_policy=RetryPolicy.disabled(),
            disable_metrics=True,
            transport=_sandbox_transport(),
        )

    async def _create_sandbox(
        self,
        scope,
        domains,
        timeout_seconds,
        *,
        persistent,
        lifetime=None,
        profile="small",
        capacity_scope=None,
        session_id=None,
        record=None,
        deadline=None,
    ):
        settings = self.settings
        lifetime = lifetime or self._lifetime_seconds(
            timeout_seconds, persistent=persistent
        )
        capacity_scope = capacity_scope or _scope_for_execution(scope)
        if not capacity_scope.reservation and self.capacity._tracking_enabled(
            capacity_scope
        ):
            capacity_scope = CapacityScope(
                consumer_key=capacity_scope.consumer_key,
                workspace_key=capacity_scope.workspace_key,
                reservation={
                    "id": uuid4().hex,
                    "profiles": [profile],
                    "member": "run",
                    "owner": session_id or uuid4().hex,
                    "ephemeral": not persistent,
                },
            )
        if self.capacity._tracking_enabled(capacity_scope):

            async def reserve(records):
                await self.capacity.restore(records)
                return await self.capacity.acquire(
                    lifetime, capacity_scope
                ), capacity_scope.reservation

            intent = None
            if record is None:
                intent = ExecutionPlacement(
                    id=capacity_scope.reservation["id"],
                    workspace_id=capacity_scope.workspace_key or "",
                    run_id=None,
                    host_id=settings.opensandbox_host_id,
                    host_fingerprint=host_fingerprint(settings),
                    profile_fingerprint=execution_profile(settings)["fingerprint"],
                    profiles=capacity_scope.reservation["profiles"],
                    expires_at=datetime.now(UTC) + timedelta(seconds=lifetime),
                    consumer_key=capacity_scope.consumer_key,
                )
            slot = await self.store.admit(
                settings, record, scope, reserve, intent=intent
            )
        else:
            slot = await self.capacity.acquire(lifetime, capacity_scope)
        if record is not None and not self.capacity._tracking_enabled(capacity_scope):
            try:
                await self.store.publish(
                    record,
                    scope=scope,
                    capacity_token=slot,
                    capacity_reservation=capacity_scope.reservation,
                    sandbox_id=None,
                    creation_pending=True,
                )
            except BaseException:
                await self.capacity.release(slot, capacity_scope)
                raise
        config = self._connection_config(timeout_seconds)
        sandbox = None
        metadata = {
            "owner": "nexaflow",
            "execution": str(uuid4()),
            "purpose": "run" if persistent else "ephemeral",
            "host": settings.opensandbox_host_id,
            "control_plane": host_fingerprint(settings)[:32],
        }
        if session_id is not None:
            metadata["session"] = session_id
        if scope:
            metadata.update(
                workspace=_metadata_label(scope.workspace_id),
                invocation=_metadata_label(scope.invocation_id),
            )
            if scope.run_id:
                metadata["run"] = _metadata_label(scope.run_id)
        try:
            sandbox = await pool.acquire(self, profile, lifetime)
            if sandbox is not None:
                self._capacity_slots[self._sandbox_key(sandbox.id)] = slot
                self._scope_slots[self._sandbox_key(sandbox.id)] = capacity_scope
                await sandbox.patch_metadata({**metadata, "pool": ""})
                if domains:
                    await self._allow_egress(sandbox, domains)
            else:
                sandbox = await _create_guest(
                    settings.opensandbox_image,
                    connection_config=config,
                    metadata=metadata,
                    timeout=timedelta(seconds=lifetime),
                    ready_timeout=timedelta(seconds=30),
                    resource=RESOURCES[profile],
                    network_policy=NetworkPolicy(
                        default_action="deny",
                        egress=[
                            *(
                                NetworkRule(action="deny", target=cidr)
                                for cidr in DENIED_NETWORKS
                            ),
                            *(
                                NetworkRule(action="allow", target=domain)
                                for domain in domains
                            ),
                        ],
                    ),
                )
                self._capacity_slots[self._sandbox_key(sandbox.id)] = slot
                self._scope_slots[self._sandbox_key(sandbox.id)] = capacity_scope
            log_event(
                logger,
                logging.INFO,
                "OpenSandbox guest created.",
                sandbox_id=sandbox.id,
                profile=profile,
                persistent=persistent,
                domains=len(domains),
            )
            await self._require_enforcement(sandbox, domains)
        except BaseException as exc:
            if sandbox is not None:
                await lifecycle.destroy_sandbox(self, sandbox, deadline=deadline)
            else:
                await config.close_transport_if_owned()
                # The SDK can wrap transport/ready failures and failed cleanup
                # in another exception. Without an ID or a confirmed deletion,
                # any failed create may still have left a live guest. Keep the
                # intent and reservation until reconciliation/native expiry.
            if isinstance(exc, asyncio.CancelledError):
                raise
            raise ExecutionNotStarted(_UNAVAILABLE) from exc
        return sandbox

    async def _allow_egress(self, sandbox, domains) -> None:
        try:
            await sandbox.patch_egress_rules(
                [NetworkRule(action="allow", target=domain) for domain in domains]
            )
            await self._require_enforcement(sandbox, domains)
        except ExecutionError as exc:
            raise ExecutionNotStarted(str(exc)) from exc
        except Exception as exc:
            raise ExecutionNotStarted(_UNAVAILABLE) from exc

    async def _revoke_egress(self, sandbox, domains) -> None:
        """Remove the egress a command used; raise on failure so caller closes guest."""
        try:
            await sandbox.delete_egress_rules(list(domains))
            await self._require_enforcement(sandbox, [])
        except Exception:
            logger.warning(
                "OpenSandbox egress revocation failed; closing sandbox",
                extra={"sandbox_id": sandbox.id, "domains": list(domains)},
            )
            raise

    async def _delete_sandbox(self, sandbox_id: str) -> None:
        # The SDK reconnects via guest ports and logs even an expected 404
        # from kill_sandbox. Use the idempotent lifecycle endpoint directly.
        base = self.settings.opensandbox_url.rstrip("/")
        request_id = uuid4().hex
        log_event(
            logger, logging.INFO, "OpenSandbox DELETE started.",
            sandbox_id=sandbox_id, request_id=request_id,
            host_id=self.settings.opensandbox_host_id,
        )
        response = await _sandbox_http_client().delete(
            f"{base}/v1/sandboxes/{quote(sandbox_id, safe='')}",
            headers={
                "OPEN-SANDBOX-API-KEY": self.settings.opensandbox_api_key,
                "X-Request-ID": request_id,
            },
            timeout=lifecycle.CLEANUP_REQUEST_TIMEOUT_SECONDS,
        )
        if response.status_code != 404:
            response.raise_for_status()

    async def close_session(self, workspace_id: str, run_id: str) -> None:
        if not self.settings.execution_enabled:
            return
        from app.infra.execution.placement import placement_id

        await self.capacity.discard_waiter(placement_id(workspace_id, run_id))
        for record in await self.store.for_run(
            workspace_id, run_id, self.settings.opensandbox_host_id
        ):
            await lifecycle.close_record(self, record)

    async def reclaim_sessions(self) -> None:
        await lifecycle.reclaim_sessions(self)

    async def read_session_file(self, workspace_id, run_id, path, max_bytes):
        if (
            not isinstance(path, str)
            or re.fullmatch(
                r"/tmp/nexaflow-exports/[a-f0-9]{32}/(?:[0-9]|[1-6][0-9]|7[01])", path
            )
            is None
            or type(max_bytes) is not int
            or not 0 < max_bytes <= 5 * 1024 * 1024
        ):
            raise ExecutionError("Invalid sandbox export path.")
        if not self.settings.execution_enabled:
            raise ExecutionNotStarted(
                "OpenSandbox is not configured; local execution is disabled."
            )
        scope = execution_scope.get()
        if not scope or (scope.workspace_id, scope.run_id) != (workspace_id, run_id):
            raise ExecutionNotStarted("Run execution scope is unavailable.")
        # A read never creates a guest: a missing session means the workspace
        # is gone, and a fresh guest would only hold an empty workspace.
        record, run, _, stale = await self.store.acquire_existing(
            self.settings, scope, 30
        )
        try:
            sandbox, reset = await self._connect_record(
                record, scope, 30, profile=run.resource_profile, allow_create=False
            )
            if stale:
                await self._stop_stale_processes(sandbox)
            if reset:
                raise ExecutionError("Sandbox export was lost after workspace reset.")
            if not await self.store.current(record, scope):
                raise ExecutionBusy("Run sandbox lease was lost.")

            async def read():
                content = bytearray()
                async with asyncio.timeout(30):
                    stream = await sandbox.files.read_bytes_stream(path)
                    async for chunk in stream:
                        content.extend(chunk)
                        if len(content) > max_bytes:
                            raise ExecutionError("Sandbox export exceeds its limit.")
                return bytes(content)

            return await self._fenced(record, scope, read())
        finally:
            await self.store.release(record)

    async def _read_policy(self, sandbox) -> tuple[dict, dict, set, set]:
        """Read the effective egress policy of a guest.

        Returns the raw status, the policy, the denied targets and the
        currently allowed targets.
        """
        return await self._fetch_policy(sandbox)

    async def _fetch_policy(self, sandbox) -> tuple[dict, dict, set, set]:
        endpoint = await sandbox.get_endpoint(18080)
        url = f"{self.settings.opensandbox_url.rstrip('/')}/v1/sandboxes/{sandbox.id}/proxy/18080/policy"
        async with _sandbox_http_client().stream(
            "GET",
            url,
            headers={
                **endpoint.headers,
                "OPEN-SANDBOX-API-KEY": self.settings.opensandbox_api_key,
            },
            timeout=10,
        ) as response:
            response.raise_for_status()
            payload = bytearray()
            async for chunk in response.aiter_bytes():
                payload.extend(chunk)
                if len(payload) > 16384:
                    raise ExecutionError(
                        "OpenSandbox returned an oversized network policy."
                    )
        status = json.loads(payload)
        policy = status.get("policy", {})
        rules = policy.get("egress", [])
        denies = {rule.get("target") for rule in rules if rule.get("action") == "deny"}
        allows = {rule.get("target") for rule in rules if rule.get("action") == "allow"}
        return status, policy, denies, allows

    def _assert_enforcement(self, status, policy, denies) -> None:
        """Enforce the security invariants that no rule change can relax."""
        if (
            status.get("enforcementMode") != "dns+nft"
            or policy.get("defaultAction") != "deny"
            or not set(DENIED_NETWORKS).issubset(denies)
        ):
            raise ExecutionError(
                "OpenSandbox requires dns+nft enforcement with private-network denial; execution is disabled."
            )

    async def _require_enforcement(self, sandbox, domains):
        status, policy, denies, allows = await self._read_policy(sandbox)
        self._assert_enforcement(status, policy, denies)
        if allows != set(domains):
            raise ExecutionError(
                "OpenSandbox network policy does not match the requested egress; execution is disabled."
            )

    async def _reconcile_egress(self, sandbox, domains) -> None:
        """Make the guest's allow list exactly the requested domains.

        A worker that died between granting and revoking an egress rule leaves
        the guest with a wider allow list than the current request. Reconciling
        instead of demanding an exact match keeps the workspace: the leftover
        rule is removed before any new code runs.
        """
        try:
            status, policy, denies, allows = await self._read_policy(sandbox)
            self._assert_enforcement(status, policy, denies)
            desired = set(domains)
            stale = sorted(allows - desired)
            missing = sorted(desired - allows)
            if stale:
                await sandbox.delete_egress_rules(stale)
            if missing:
                await sandbox.patch_egress_rules(
                    [NetworkRule(action="allow", target=domain) for domain in missing]
                )
            await self._require_enforcement(sandbox, domains)
        except ExecutionError as exc:
            raise ExecutionNotStarted(str(exc)) from exc
        except Exception as exc:
            raise ExecutionNotStarted(_UNAVAILABLE) from exc
