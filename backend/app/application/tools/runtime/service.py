"""Durable, provider-neutral Tool execution."""

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.application.tools.runtime.adapters import build_tool_adapter
from app.application.tools.runtime.integration_access import integration_run
from app.application.tools.runtime.ownership import invoke_owned
from app.domain.agents.approval import can_use_allowed_network
from app.domain.tools.access.permissions import evaluate_tool_authorization
from app.domain.tools.catalog.service import image_options_upgrade
from app.domain.tools.catalog.visibility import INTERACTIVE_SANDBOX_TOOLS
from app.domain.tools.mcp.agent_calls import agent_call_options
from app.domain.tools.runtime import (
    TOOL_APPROVAL_AUTO,
    TOOL_APPROVAL_DISABLED,
    TOOL_APPROVAL_EACH_CALL,
    TOOL_INVOCATION_AWAITING_APPROVAL,
    TOOL_INVOCATION_CLAIMABLE_STATUSES,
    TOOL_INVOCATION_FAILED,
    TOOL_INVOCATION_QUEUED,
    TOOL_INVOCATION_RUNNING,
    TOOL_INVOCATION_SUCCEEDED,
    TOOL_INVOCATION_TERMINAL_STATUSES,
    TOOL_INVOCATION_UNCERTAIN,
    TOOL_SAFE_EXTERNAL_EFFECTS,
    TOOL_UNCERTAIN_EFFECTS,
    effective_tool_access_sources,
    is_mailbox_tool,
    normalize_tool_arguments,
    tool_access_source_allowed,
    tool_arguments_hash,
    tool_input_size_limit,
    tool_snapshot_from_payload,
    tool_snapshot_payload,
    validate_tool_arguments,
    validate_tool_output,
)
from app.entities.defaults import utc_now
from app.entities.tools import ToolInvocation, ToolSnapshot
from app.infra.config.settings import Settings
from app.infra.db.repositories.agents import repository as run_repository
from app.infra.db.repositories.governance import network as network_repository
from app.infra.db.repositories.identity import users as user_repository
from app.infra.db.repositories.tools import mcp as mcp_repository
from app.infra.db.repositories.tools import remote_tasks as remote_task_repository
from app.infra.db.repositories.tools import repository as tool_repository
from app.infra.db.repositories.workspaces import repository as workspace_repository
from app.infra.db.repositories.workspaces import (
    resource_permissions as permission_repository,
)
from app.infra.db.session import get_session_factory
from app.infra.execution.network import egress_decision, requested_domains
from app.infra.observability.telemetry import execution_span, record_execution_outcome
from app.ports.tools import (
    ToolAdapter,
    ToolAdapterBusy,
    ToolInvocationContext,
    ToolInvocationOwnershipLost,
    ToolRuntimeResult,
)


class ToolInvocationBusy(RuntimeError):
    def __init__(self, message: str, resource_wait: dict | None = None) -> None:
        super().__init__(message)
        self.resource_wait = resource_wait or {}


class ToolInvocationConflict(ValueError):
    pass


async def _network_approval_required(db, context, arguments):
    domains = requested_domains(arguments.get("domains"))
    policy = await network_repository.get(db)
    decision = egress_decision(policy.rules, domains)
    if decision == "deny":
        raise ValueError("Domain denied by the sandbox network policy.")
    if decision != "allow":
        return True
    # Derive consent from the frozen Run, never a tool argument or caller hint.
    run = await run_repository.get_agent_run_by_id(db, context.run_id)
    return not (
        run
        and run.workspace_id == context.workspace_id
        and run.execution_user_id == context.execution_user_id
        and run.access_source == context.access_source
        and can_use_allowed_network(run)
    )


async def queue_tool_invocation(
    db: AsyncSession,
    snapshot: ToolSnapshot,
    arguments: dict[str, Any],
    context: ToolInvocationContext,
) -> ToolInvocation:
    _validate_context(context)
    arguments = normalize_tool_arguments(
        snapshot.function_name,
        snapshot.input_schema,
        arguments,
    )
    validate_tool_arguments(snapshot, arguments)
    arguments_hash = tool_arguments_hash(
        arguments, max_bytes=tool_input_size_limit(snapshot)
    )
    resource_snapshot = context.resource_snapshot
    if snapshot.execution_spec.get("builtin") == "image_generation":
        from app.application.tools.runtime.adapters.image_generation import (
            build_image_model_resource_snapshot,
        )

        resource_snapshot = await build_image_model_resource_snapshot(
            db,
            context.workspace_id,
            context.image_model_id,
            user_id=context.execution_user_id
            if context.access_source == "console"
            else None,
        )
    payload = {
        "tool_snapshot": tool_snapshot_payload(snapshot),
        "deadline_at": context.deadline_at.isoformat(),
        "execution_timeout_seconds": max(
            0.001, (context.deadline_at - utc_now()).total_seconds()
        ),
        "resource_snapshot": resource_snapshot,
        "approval_required": (
            context.approval_required
            if context.approval_required is not None
            else snapshot.approval == TOOL_APPROVAL_EACH_CALL
        ),
    }
    builtin = snapshot.execution_spec.get("builtin")
    if builtin in INTERACTIVE_SANDBOX_TOOLS:
        if context.origin != "agent" or not context.run_id or context.access_source not in {"console", "public"}:
            raise ValueError("This operation requires an interactive Agent Run.")
        payload["approval_required"] = (
            await _network_approval_required(db, context, arguments)
            if builtin == "network_bash"
            else True
        )
    if is_mailbox_tool(snapshot) and snapshot.effect == "external_write":
        payload["approval_required"] = True
    if builtin == "skill_dependency_install" and context.origin == "agent":
        payload["approval_required"] = True
    if snapshot.execution_spec.get("builtin") == "image_generation":
        payload["dispatch_state"] = "not_started"
    approval_required = bool(payload["approval_required"])
    candidate = ToolInvocation(
        workspace_id=context.workspace_id,
        origin=context.origin,
        root_run_id=context.root_run_id,
        run_id=context.run_id,
        invocation_id=context.invocation_id,
        execution_user_id=context.execution_user_id,
        access_source=context.access_source,
        tool_id=snapshot.tool_id,
        tool_version_id=snapshot.version_id,
        policy_snapshot=payload,
        arguments=arguments,
        arguments_hash=arguments_hash,
        idempotency_key=context.idempotency_key,
        status=(
            TOOL_INVOCATION_AWAITING_APPROVAL
            if approval_required
            else TOOL_INVOCATION_QUEUED
        ),
    )
    invocation = await tool_repository.create_or_get_tool_invocation(db, candidate)
    if not _same_invocation(invocation, candidate):
        raise ToolInvocationConflict(
            "Tool invocation idempotency key was reused with different data."
        )
    if invocation.status in TOOL_INVOCATION_CLAIMABLE_STATUSES:
        refreshed = await tool_repository.refresh_tool_invocation_deadline(
            db,
            invocation.workspace_id,
            invocation.id,
            context.deadline_at,
        )
        if refreshed is not None:
            invocation = refreshed
    return invocation


async def execute_tool_invocation(
    invocation_id: str,
    settings: Settings,
    worker_task_id: str,
    *,
    adapter: ToolAdapter | None = None,
    run_worker_task_id: str | None = None,
    lease_lost: asyncio.Event | None = None,
    on_started: Callable[[], Awaitable[None]] | None = None,
    on_log: Callable[[str], Awaitable[None]] | None = None,
) -> ToolRuntimeResult:
    async with get_session_factory()() as db:
        invocation = await tool_repository.get_tool_invocation_by_id(db, invocation_id)
        if invocation is None:
            raise ValueError("Tool invocation not found.")
        if invocation.status in TOOL_INVOCATION_TERMINAL_STATUSES:
            return _stored_result(invocation)
        if invocation.status == TOOL_INVOCATION_AWAITING_APPROVAL:
            return _failure("approval_required", "Tool invocation requires approval.")

        try:
            snapshot, context = _load_invocation_contract(invocation)
        except ValueError:
            return await _fail_pending(
                db,
                invocation,
                _failure(
                    "invalid_tool_snapshot", "Tool invocation snapshot is invalid."
                ),
            )
        now = utc_now()
        resumable_remote_task = False
        if snapshot.kind == "mcp" and snapshot.execution_spec.get("long_task"):
            resumable_remote_task = (
                await remote_task_repository.get(db, invocation.id) is not None
            )
        if invocation.resource_wait:
            wait_deadline = datetime.fromisoformat(
                invocation.resource_wait["deadline_at"]
            )
            if now >= wait_deadline:
                return await _fail_pending(
                    db,
                    invocation,
                    _failure(
                        "tool_resource_wait_expired",
                        "Waiting for execution resources timed out.",
                    ),
                )
            retry_at = datetime.fromisoformat(
                invocation.resource_wait["next_attempt_at"]
            )
            if now < retry_at:
                raise ToolInvocationBusy(
                    "Waiting for execution resources.", invocation.resource_wait
                )
            timeout_seconds = invocation.policy_snapshot.get(
                "execution_timeout_seconds", settings.agent_tool_timeout_seconds
            )
            deadline = now + timedelta(seconds=timeout_seconds)
            if invocation.run_id:
                from app.infra.db.repositories.agents import repository as runs

                run = await runs.get_agent_run_by_id(db, invocation.run_id)
                if run and run.execution_deadline_at:
                    run_deadline = run.execution_deadline_at
                    deadline = min(
                        deadline,
                        run_deadline.replace(tzinfo=UTC)
                        if run_deadline.tzinfo is None
                        else run_deadline,
                    )
            invocation.policy_snapshot = {
                **invocation.policy_snapshot,
                "deadline_at": deadline.isoformat(),
            }
            await tool_repository.refresh_tool_invocation_deadline(
                db, invocation.workspace_id, invocation.id, deadline
            )
            snapshot, context = _load_invocation_contract(invocation)
        if invocation.status == TOOL_INVOCATION_RUNNING:
            lease_expires_at = invocation.lease_expires_at
            if lease_expires_at is not None and lease_expires_at.tzinfo is None:
                lease_expires_at = lease_expires_at.replace(tzinfo=UTC)
            if lease_expires_at is not None and lease_expires_at >= now:
                raise ToolInvocationBusy("Tool invocation is owned by another worker.")
            if (
                snapshot.effect in TOOL_UNCERTAIN_EFFECTS
                and not resumable_remote_task
                and invocation.policy_snapshot.get("dispatch_state") != "not_started"
            ):
                return await _fail_pending(
                    db,
                    invocation,
                    _failure(
                        "tool_outcome_uncertain",
                        "Tool invocation outcome is uncertain after worker recovery.",
                        uncertain=True,
                    ),
                )
            if (
                invocation.attempts >= invocation.max_attempts
                and not resumable_remote_task
            ):
                return await _fail_pending(
                    db,
                    invocation,
                    _failure(
                        "tool_attempts_exhausted",
                        "Tool invocation attempts were exhausted.",
                    ),
                )
        live_error, mcp_server = await _validate_live_state(db, invocation, snapshot)
        if live_error is not None:
            return await _fail_pending(db, invocation, live_error)
        needs_owner_approval = snapshot.kind == "integration" and (
            context.approval_required
            or (is_mailbox_tool(snapshot) and snapshot.effect == "external_write")
        )
        if needs_owner_approval and (
            context.approval_required is not True
            or invocation.approved_by_user_id != context.execution_user_id
            or not invocation.approved_at
        ):
            return await _fail_pending(
                db, invocation, _failure("approval_required", "Tool invocation requires approval.")
            )
        try:
            validate_tool_arguments(snapshot, invocation.arguments)
        except ValueError as exc:
            return await _fail_pending(
                db,
                invocation,
                _failure(
                    "invalid_tool_arguments",
                    str(exc)[:1000] or "Tool arguments are invalid.",
                ),
            )

        if context.deadline_at <= now:
            return await _fail_pending(
                db,
                invocation,
                _failure("tool_deadline_exceeded", "Tool invocation deadline expired."),
            )
        claimed = await tool_repository.claim_tool_invocation(
            db,
            invocation.workspace_id,
            invocation.id,
            worker_task_id,
            now,
            now + timedelta(seconds=settings.agent_executor_lease_seconds),
            **({"resume": True} if resumable_remote_task else {}),
        )
        await db.commit()
        if not claimed:
            current = await tool_repository.get_tool_invocation(
                db,
                invocation.workspace_id,
                invocation.id,
            )
            if (
                current is not None
                and current.status in TOOL_INVOCATION_TERMINAL_STATUSES
            ):
                return _stored_result(current)
            raise ToolInvocationBusy("Tool invocation is owned by another worker.")
        selected_adapter = adapter or build_tool_adapter(snapshot, settings, mcp_server)
        context = replace(
            context,
            worker_task_id=worker_task_id,
            run_worker_task_id=run_worker_task_id,
            ownership_lost=asyncio.Event(),
        )
        installing = snapshot.kind == "builtin" and snapshot.execution_spec.get(
            "builtin"
        ) in {"install_dependencies", "skill_dependency_install"}
        if installing:
            from app.application.projects.service import project_dependency_hash

            expected_hash = await project_dependency_hash(
                db, context, invocation.arguments
            )
            context = replace(
                context,
                resource_snapshot={
                    **context.resource_snapshot,
                    "project_environment_hash": expected_hash,
                },
            )

    result = _failure("tool_adapter_mismatch", "Tool provider is unavailable.")
    if selected_adapter.kind == snapshot.kind:
        remaining = max(0.001, (context.deadline_at - utc_now()).total_seconds())
        from app.ports.execution import ExecutionScope, execution_scope

        scope = ExecutionScope(
            context.workspace_id,
            context.invocation_id,
            context.run_id,
            run_worker_task_id,
            on_log=on_log if context.access_source == "console" else None,
        )
        try:
            async with asyncio.timeout(remaining):
                scope_token = execution_scope.set(scope)
                try:
                    # The claim is committed; approvals and stored-result
                    # replays return above without announcing a new execution.
                    if on_started is not None:
                        await on_started()
                    with execution_span("tool.execute", {
                        "workspace.id": invocation.workspace_id,
                        "run.id": invocation.run_id or "",
                        "tool.invocation_id": invocation.id,
                        "tool.name": snapshot.function_name,
                        "tool.kind": snapshot.kind,
                    }) as span:
                        result = await invoke_owned(
                            selected_adapter,
                            snapshot,
                            invocation.arguments,
                            context,
                            settings,
                            lease_lost,
                        )
                        span.set_attribute("tool.ok", result.ok)
                        record_execution_outcome(
                            "succeeded" if result.ok else result.outcome,
                            failed=not result.ok,
                        )
                        if not result.ok:
                            span.set_attribute("tool.outcome", result.error_code or "failed")
                finally:
                    execution_scope.reset(scope_token)
        except ToolInvocationOwnershipLost:
            result = _failure(
                "tool_ownership_lost",
                "Tool invocation ownership was lost.",
                uncertain=scope.attempt.unconfirmed
                or (
                    snapshot.effect in TOOL_UNCERTAIN_EFFECTS
                    and invocation.policy_snapshot.get("dispatch_state") != "not_started"
                ),
            )
        except ToolAdapterBusy as exc:
            if not scope.attempt.unconfirmed:
                async with get_session_factory()() as db:
                    now = utc_now()
                    wait = dict(invocation.resource_wait)
                    if not wait:
                        wait_deadline = now + timedelta(seconds=300)
                        if invocation.run_id:
                            from app.infra.db.repositories.agents import (
                                repository as runs,
                            )

                            run = await runs.get_agent_run_by_id(db, invocation.run_id)
                            if run and run.execution_deadline_at:
                                end = run.execution_deadline_at
                                wait_deadline = min(
                                    wait_deadline,
                                    end.replace(tzinfo=UTC)
                                    if end.tzinfo is None
                                    else end,
                                )
                        wait = {
                            "schema_version": 1,
                            "queued_at": now.isoformat(),
                            "deadline_at": wait_deadline.isoformat(),
                        }
                    cause = exc.__cause__ or exc
                    while cause.__cause__ is not None and not hasattr(cause, "reason"):
                        cause = cause.__cause__
                    wait.update(
                        reason=getattr(cause, "reason", "provider_busy"),
                        resources=getattr(cause, "resources", {}),
                        next_attempt_at=(
                            now
                            + timedelta(
                                seconds=settings.agent_executor_heartbeat_seconds
                            )
                        ).isoformat(),
                    )
                    await tool_repository.requeue_tool_invocation(
                        db,
                        invocation.workspace_id,
                        invocation.id,
                        worker_task_id,
                        "tool_resource_wait",
                        "Waiting for execution resources.",
                        now,
                        resource_wait=wait,
                    )
                    await db.commit()
                raise ToolInvocationBusy(
                    "Waiting for execution resources.", wait
                ) from exc
            result = _failure(
                "tool_outcome_uncertain",
                "Tool invocation outcome is uncertain after dispatch.",
                uncertain=True,
            )
        except TimeoutError:
            result = _failure(
                "tool_deadline_exceeded",
                "Tool invocation deadline expired.",
                uncertain=scope.attempt.unconfirmed
                or (
                    snapshot.effect in TOOL_UNCERTAIN_EFFECTS
                    and invocation.policy_snapshot.get("dispatch_state") != "not_started"
                ),
            )
        except Exception:
            result = _failure(
                "tool_execution_failed",
                "Tool execution failed.",
                uncertain=scope.attempt.unconfirmed
                or (
                    snapshot.effect in TOOL_UNCERTAIN_EFFECTS
                    and invocation.policy_snapshot.get("dispatch_state") != "not_started"
                ),
            )

    if result.ok:
        try:
            validate_tool_output(snapshot, result.data)
        except ValueError:
            result = _failure("invalid_tool_output", "Tool output is invalid.")

    async with get_session_factory()() as db:
        # Expiry alone does not discard a completed response. A changed owner
        # or terminal Run does; serialize the check with cancellation.
        owned = await tool_repository.owned_tool_invocation(
            db, context, utc_now(), require_live_lease=False,
        )
        if owned is None:
            stored = await tool_repository.get_tool_invocation(
                db, invocation.workspace_id, invocation.id,
            )
            if (
                stored is not None
                and stored.status in TOOL_INVOCATION_TERMINAL_STATUSES
            ):
                return _stored_result(stored)
            return _failure(
                "tool_result_not_persisted",
                "Tool result could not be persisted.",
                uncertain=result.outcome == "uncertain"
                or snapshot.effect in TOOL_UNCERTAIN_EFFECTS,
            )
        stored = await tool_repository.get_tool_invocation(
            db,
            invocation.workspace_id,
            invocation.id,
        )
        if stored is None:
            return _failure(
                "tool_result_not_persisted",
                "Tool result could not be persisted.",
                uncertain=result.outcome == "uncertain"
                or snapshot.effect in TOOL_UNCERTAIN_EFFECTS,
            )
        _apply_result(stored, result)
        saved = await tool_repository.finalize_tool_invocation(
            db,
            stored.workspace_id,
            stored.id,
            worker_task_id,
            stored,
        )
        if saved and installing:
            from app.application.projects.service import checkpoint_dependencies

            await checkpoint_dependencies(db, context, stored)
        await db.commit()
        if not saved:
            return _failure(
                "tool_result_not_persisted",
                "Tool result could not be persisted.",
                uncertain=result.outcome == "uncertain"
                or snapshot.effect in TOOL_UNCERTAIN_EFFECTS,
            )
    return result


async def _validate_live_state(
    db: AsyncSession,
    invocation: ToolInvocation,
    snapshot: ToolSnapshot,
    *,
    preflight: bool = False,
) -> tuple[ToolRuntimeResult | None, Any]:
    if snapshot.kind == "python" or snapshot.function_name == "inline_python":
        return _failure("tool_disabled", "Tool is disabled."), None
    tool = await tool_repository.get_tool(db, invocation.workspace_id, snapshot.tool_id)
    if tool is None or tool.status != "active":
        return _failure("tool_disabled", "Tool is disabled."), None
    source = await tool_repository.get_tool_source(
        db,
        invocation.workspace_id,
        snapshot.source_id,
    )
    if source is None or source.status != "active" or tool.availability != "available":
        return _failure("tool_unavailable", "Tool is unavailable."), None
    version = await tool_repository.get_tool_version(
        db,
        invocation.workspace_id,
        snapshot.version_id,
    )
    if (
        version is None
        or tool.source_id != source.id
        or tool.kind != snapshot.kind
        or tool.function_name != snapshot.function_name
        or version.tool_id != tool.id
        or version.definition_hash != snapshot.definition_hash
        or version.display_name != snapshot.display_name
        or version.description != snapshot.description
        or version.input_schema != snapshot.input_schema
        or version.output_schema != snapshot.output_schema
        or version.execution_spec != snapshot.execution_spec
    ):
        return _failure("tool_definition_changed", "Tool definition changed."), None
    # A catalog-only migration advances the live policy pointer once. The
    # invocation still validates and executes the original immutable contract.
    policy_version = version
    policy_revision = snapshot.policy_revision
    if tool.current_version_id != version.id:
        upgraded = image_options_upgrade(tool, snapshot)
        if upgraded is None:
            return _failure("tool_definition_changed", "Tool definition changed."), None
        policy_version = upgraded
        policy_revision += 1
    policy = await tool_repository.get_tool_policy(db, invocation.workspace_id, tool.id)
    policy_matches = (
        policy is not None
        and policy.id == snapshot.policy_id
        and policy.revision == policy_revision
        and policy.tool_version_id == policy_version.id
        and policy.definition_hash == policy_version.definition_hash
        and policy.approval == snapshot.approval
        and policy.effect == snapshot.effect
        and effective_tool_access_sources(policy.allowed_access_sources)
        == effective_tool_access_sources(snapshot.allowed_access_sources)
        and policy.workflow_callable == snapshot.workflow_callable
        and policy.parallel_safe == snapshot.parallel_safe
    )
    if not policy_matches:
        return _failure("tool_policy_changed", "Tool policy changed."), None
    if snapshot.approval == TOOL_APPROVAL_DISABLED:
        return _failure("tool_disabled", "Tool is disabled."), None
    if not tool_access_source_allowed(
        snapshot.allowed_access_sources,
        invocation.access_source,
    ):
        return _failure(
            "tool_access_source_denied", "Tool access source is denied."
        ), None
    if invocation.access_source == "api" and (
        snapshot.approval != TOOL_APPROVAL_AUTO
        or snapshot.effect not in TOOL_SAFE_EXTERNAL_EFFECTS
    ):
        return _failure(
            "tool_access_source_denied", "Tool access source is denied."
        ), None
    if invocation.origin == "workflow" and not snapshot.workflow_callable:
        return _failure(
            "tool_not_workflow_callable", "Tool cannot run in a Workflow."
        ), None
    if (
        snapshot.execution_spec.get("workflow_only") is True
        and invocation.origin != "workflow"
    ):
        return _failure("tool_not_agent_callable", "Tool cannot run in an Agent."), None

    actor = await user_repository.get_user_by_id(db, snapshot.bound_by_user_id)
    membership = (
        await workspace_repository.get_workspace_membership(
            db,
            invocation.workspace_id,
            snapshot.bound_by_user_id,
        )
        if actor is not None
        else None
    )
    grant = (
        await permission_repository.get_user_grant(
            db,
            invocation.workspace_id,
            "tool",
            tool.id,
            snapshot.bound_by_user_id,
        )
        if actor is not None
        else None
    )
    authorization = (
        evaluate_tool_authorization(
            tool,
            actor,
            membership.role if membership is not None else None,
            grant,
        )
        if actor is not None
        else None
    )
    allowed = authorization is not None and (
        authorization.access.can_manage
        if invocation.origin == "test" and tool.created_by_user_id is not None
        else authorization.access.can_use
    )
    if not allowed:
        return _failure("tool_access_revoked", "Tool access was revoked."), None

    execution_user = (
        actor
        if actor is not None and actor.id == invocation.execution_user_id
        else await user_repository.get_user_by_id(db, invocation.execution_user_id)
    )
    execution_membership = (
        membership
        if execution_user is not None and execution_user.id == snapshot.bound_by_user_id
        else await workspace_repository.get_workspace_membership(
            db,
            invocation.workspace_id,
            invocation.execution_user_id,
        )
        if execution_user is not None
        else None
    )
    if (
        execution_user is None
        or not execution_user.is_active
        or (not execution_user.is_global_admin and execution_membership is None)
    ):
        return _failure(
            "tool_execution_access_revoked",
            "Tool execution access was revoked.",
        ), None

    server = None
    if snapshot.kind == "integration":
        from app.infra.db.repositories.tools import integrations

        owner_test = (
            invocation.origin == "test"
            and invocation.access_source == "console"
            and not is_mailbox_tool(snapshot)
        )
        # Preflight has no Run yet. Only dispatch can establish that the
        # account belongs to the persisted, authorized consumer.
        agent_call = (
            invocation.origin == "agent"
            and invocation.access_source in {"console", "public", "automation"}
            and (preflight or await integration_run(db, invocation, snapshot) is not None)
        )
        if (
            invocation.execution_user_id != snapshot.bound_by_user_id
            or source.created_by_user_id != snapshot.bound_by_user_id
            or source.kind != "integration"
            or not (owner_test or agent_call)
        ):
            return _failure(
                "tool_access_source_denied", "Only the task owner can authorize this integration."
            ), None
        connection = await integrations.connection_by_id(db, snapshot.execution_spec.get("connection_id"))
        if (
            connection is None
            or connection.workspace_id != invocation.workspace_id
            or connection.user_id != invocation.execution_user_id
            or connection.source_id != source.id
            or connection.provider != snapshot.execution_spec.get("provider")
            or connection.generation != snapshot.execution_spec.get("generation")
            or connection.status != "connected"
        ):
            return _failure("integration_unavailable", "Integration is not installed for this user. Please install again."), None
    if snapshot.kind == "mcp":
        server = (
            await mcp_repository.get_mcp_server_by_id(db, source.mcp_server_id)
            if source.mcp_server_id is not None
            else None
        )
        if (
            server is None
            or server.workspace_id != invocation.workspace_id
            or server.status != "active"
            or server.transport not in {"streamable_http", "sse"}
        ):
            return _failure("tool_unavailable", "Tool is unavailable."), None
        resources = invocation.policy_snapshot.get("resource_snapshot", {})
        if resources.get("subagent_read") and not agent_call_options(
            server, snapshot
        ).get("subagent_read"):
            return _failure("tool_access_revoked", "Tool access was revoked."), None
    return None, server


async def list_recoverable_tool_test_invocation_ids() -> list[str]:
    async with get_session_factory()() as db:
        now = utc_now()
        invocation_ids = (
            await tool_repository.list_recoverable_tool_test_invocation_ids(
                db,
                now,
            )
        )
        await db.commit()
        return invocation_ids


async def preflight_tool_snapshot(
    db: AsyncSession,
    snapshot: ToolSnapshot,
    *,
    origin: str,
    workspace_id: str,
    execution_user_id: str,
    access_source: str,
    mcp_calls: dict[str, dict] | None = None,
    private_publication: bool = False,
    consumer_id: str | None = None,
) -> ToolRuntimeResult | None:
    if snapshot.kind == "integration" and origin == "agent":
        if (
            (access_source == "public" and not consumer_id)
            or (
                consumer_id is not None
                and (private_publication or access_source == "console")
                and consumer_id != execution_user_id
            )
        ):
            return _failure(
                "tool_access_source_denied", "Only the task owner can authorize this integration."
            )
        if consumer_id is not None:
            execution_user_id = consumer_id
    invocation = ToolInvocation(
        workspace_id=workspace_id,
        origin=origin,
        execution_user_id=execution_user_id,
        access_source=access_source,
        tool_id=snapshot.tool_id,
        tool_version_id=snapshot.version_id,
    )
    failure, server = await _validate_live_state(db, invocation, snapshot, preflight=True)
    if failure is None and server is not None and mcp_calls is not None:
        options = agent_call_options(server, snapshot)
        if options:
            mcp_calls[snapshot.version_id] = options
    return failure


async def _fail_pending(
    db: AsyncSession,
    invocation: ToolInvocation,
    result: ToolRuntimeResult,
) -> ToolRuntimeResult:
    _apply_result(invocation, result)
    now = utc_now()
    invocation.finished_at = now
    invocation.updated_at = now
    await tool_repository.fail_pending_tool_invocation(
        db,
        invocation.workspace_id,
        invocation.id,
        invocation,
        now,
    )
    await db.commit()
    return result


def _load_invocation_contract(
    invocation: ToolInvocation,
) -> tuple[ToolSnapshot, ToolInvocationContext]:
    snapshot = tool_snapshot_from_payload(
        invocation.policy_snapshot.get("tool_snapshot")
    )
    deadline_value = invocation.policy_snapshot.get("deadline_at")
    if not isinstance(deadline_value, str):
        raise ValueError("Tool invocation deadline is invalid.")
    deadline = datetime.fromisoformat(deadline_value)
    if deadline.tzinfo is None:
        raise ValueError("Tool invocation deadline is invalid.")
    resource_snapshot = invocation.policy_snapshot.get("resource_snapshot", {})
    if not isinstance(resource_snapshot, dict):
        raise ValueError("Tool invocation resource snapshot is invalid.")
    context = ToolInvocationContext(
        workspace_id=invocation.workspace_id,
        origin=invocation.origin,
        root_run_id=invocation.root_run_id,
        run_id=invocation.run_id,
        invocation_id=invocation.invocation_id,
        execution_user_id=invocation.execution_user_id,
        access_source=invocation.access_source,
        deadline_at=deadline,
        idempotency_key=invocation.idempotency_key,
        resource_snapshot=resource_snapshot,
        approval_required=(
            invocation.policy_snapshot.get("approval_required")
            if isinstance(invocation.policy_snapshot.get("approval_required"), bool)
            else None
        ),
    )
    _validate_context(context)
    return snapshot, context


def _validate_context(context: ToolInvocationContext) -> None:
    if context.origin == "test":
        if context.root_run_id is not None or context.run_id is not None:
            raise ValueError("Tool tests cannot belong to a Run.")
    elif not context.root_run_id or not context.run_id:
        raise ValueError("Application Tool invocations require Run IDs.")
    if context.access_source not in {"console", "public", "api", "automation"}:
        raise ValueError("Tool invocation access source is invalid.")
    if not context.idempotency_key or not context.invocation_id:
        raise ValueError("Tool invocation identity is invalid.")


def _same_invocation(existing: ToolInvocation, candidate: ToolInvocation) -> bool:
    return existing.policy_snapshot.get(
        "tool_snapshot"
    ) == candidate.policy_snapshot.get("tool_snapshot") and all(
        getattr(existing, field) == getattr(candidate, field)
        for field in (
            "workspace_id",
            "origin",
            "root_run_id",
            "run_id",
            "invocation_id",
            "execution_user_id",
            "access_source",
            "tool_id",
            "tool_version_id",
            "arguments_hash",
        )
    )


def _apply_result(invocation: ToolInvocation, result: ToolRuntimeResult) -> None:
    invocation.status = (
        TOOL_INVOCATION_UNCERTAIN
        if result.outcome == "uncertain"
        else TOOL_INVOCATION_SUCCEEDED
        if result.ok
        else TOOL_INVOCATION_FAILED
    )
    invocation.result_data = result.data
    invocation.full_result = result.full_result
    invocation.result_summary = result.summary[:1000]
    invocation.outcome = result.outcome
    invocation.error_code = result.error_code
    invocation.error_message = (
        result.error_message[:1000] if result.error_message else None
    )
    invocation.usage = result.usage
    invocation.finished_at = utc_now()
    invocation.updated_at = invocation.finished_at


def _stored_result(invocation: ToolInvocation) -> ToolRuntimeResult:
    return ToolRuntimeResult(
        ok=invocation.status == TOOL_INVOCATION_SUCCEEDED,
        data=invocation.result_data,
        full_result=invocation.full_result,
        summary=invocation.result_summary,
        error_code=invocation.error_code,
        error_message=invocation.error_message,
        outcome=(
            "uncertain"
            if invocation.status == TOOL_INVOCATION_UNCERTAIN
            else "confirmed"
        ),
        usage=invocation.usage,
    )


def _failure(
    code: str,
    message: str,
    *,
    uncertain: bool = False,
) -> ToolRuntimeResult:
    return ToolRuntimeResult(
        ok=False,
        data=None,
        summary=message,
        error_code=code,
        error_message=message,
        outcome="uncertain" if uncertain else "confirmed",
        usage={},
    )


__all__ = [
    "ToolInvocationBusy",
    "ToolInvocationConflict",
    "execute_tool_invocation",
    "list_recoverable_tool_test_invocation_ids",
    "preflight_tool_snapshot",
    "queue_tool_invocation",
]
