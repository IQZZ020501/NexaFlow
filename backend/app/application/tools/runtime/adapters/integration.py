import asyncio

from app.application.tools.runtime.adapters.mailbox import invoke_mailbox
from app.application.tools.runtime.integration_access import integration_run
from app.domain.tools.integrations.feishu_catalog import FEISHU_CATALOG_REVISION
from app.domain.tools.integrations.service import (
    credentials,
    grant_is_current,
    release_profile,
    require_reauthorization,
)
from app.domain.tools.results import prepare_mcp_result
from app.domain.tools.runtime import is_mailbox_tool
from app.entities.defaults import utc_now
from app.infra.db.repositories.tools.integrations import connection_by_id
from app.infra.db.session import get_session_factory
from app.ports.integrations import (
    CLI_REQUIRED,
    CLI_VERSIONS,
    IntegrationProviderError,
    call_integration,
)
from app.ports.tools import ToolRuntimeResult


class IntegrationToolAdapter:
    kind = "integration"

    def __init__(self, settings):
        self.settings = settings

    async def invoke(self, snapshot, arguments, context):
        spec = snapshot.execution_spec
        dispatched = False
        grant = None
        try:
            mailbox = is_mailbox_tool(snapshot)
            if not mailbox and not self.settings.execution_enabled:
                raise IntegrationProviderError(CLI_REQUIRED)
            if not mailbox and (
                spec.get("cli_version") != CLI_VERSIONS.get(spec["provider"])
                or (
                    spec["provider"] == "feishu"
                    and spec.get("catalog_revision") != FEISHU_CATALOG_REVISION
                )
            ):
                raise IntegrationProviderError(
                    "Integration tool definition changed. Update tools and select this integration again."
                )
            async with get_session_factory()() as db:
                grant = await credentials(
                    db,
                    spec["connection_id"],
                    context.workspace_id,
                    context.execution_user_id,
                    spec["generation"],
                    self.settings,
                )
            if context.ownership_lost and context.ownership_lost.is_set():
                raise IntegrationProviderError("Tool execution ownership was lost.")
            remaining = (context.deadline_at - utc_now()).total_seconds()
            if remaining <= 0:
                raise TimeoutError("Integration operation timed out.")
            async with asyncio.timeout(remaining):
                dispatched = True

                async def call(credential):
                    async def check_connection():
                        # Staging the CLI may take seconds. Recheck ownership and the
                        # login generation immediately before releasing any material.
                        if (
                            context.deadline_at <= utc_now()
                            or context.ownership_lost
                            and context.ownership_lost.is_set()
                        ):
                            raise IntegrationProviderError(
                                "Tool execution ownership was lost."
                            )
                        async with get_session_factory()() as db:
                            if (
                                not mailbox
                                and context.origin == "agent"
                                and not await integration_run(db, context, snapshot)
                            ):
                                raise IntegrationProviderError(
                                    "Only the task owner can authorize this integration."
                                )
                            current = await connection_by_id(db, spec["connection_id"])
                        if (
                            not current
                            or current.workspace_id != context.workspace_id
                            or current.user_id != context.execution_user_id
                            or current.provider != spec["provider"]
                            or current.generation != spec["generation"]
                            or current.status != "connected"
                            or not grant_is_current(current, credential, self.settings)
                            or (
                                spec["provider"] == "tencent_meeting"
                                and current.refresh_owner
                                != credential.get("profile_owner")
                            )
                        ):
                            raise IntegrationProviderError(
                                "Integration authorization changed. Please install again."
                            )

                    if mailbox:
                        return await invoke_mailbox(
                            self.settings,
                            snapshot,
                            arguments,
                            context,
                            credential,
                            check_connection,
                        )
                    return await call_integration(
                        spec["provider"],
                        spec["operation"],
                        arguments,
                        credential,
                        context.idempotency_key,
                        settings=self.settings,
                        check_connection=check_connection,
                        timeout=(context.deadline_at - utc_now()).total_seconds(),
                        write=snapshot.effect == "external_write",
                    )

                try:
                    payload = await call(grant)
                except IntegrationProviderError as exc:
                    if not (
                        spec["provider"] == "dida"
                        and exc.unauthorized
                        and not exc.uncertain
                        and grant.get("refresh_token")
                    ):
                        raise
                    async with get_session_factory()() as db:
                        refreshed = await credentials(
                            db,
                            spec["connection_id"],
                            context.workspace_id,
                            context.execution_user_id,
                            spec["generation"],
                            self.settings,
                            rejected_token=grant["access_token"],
                        )
                    if context.ownership_lost and context.ownership_lost.is_set():
                        raise IntegrationProviderError(
                            "Tool execution ownership was lost."
                        ) from exc
                    payload = await call(refreshed)
            data, full_result = prepare_mcp_result(
                payload
                if mailbox and spec["operation"] == "download_attachment"
                else {"structuredContent": payload},
                context.idempotency_key,
            )
            return ToolRuntimeResult(
                ok=True,
                data=data,
                summary="Integration operation completed.",
                error_code=None,
                error_message=None,
                outcome="confirmed",
                usage={},
                full_result=full_result,
            )
        except (IntegrationProviderError, TimeoutError) as exc:
            if isinstance(exc, IntegrationProviderError) and exc.unauthorized:
                async with get_session_factory()() as db:
                    await require_reauthorization(
                        db,
                        spec["connection_id"],
                        spec["generation"],
                        grant,
                        self.settings,
                    )
            message = (
                str(exc)
                if isinstance(exc, IntegrationProviderError)
                else "Integration operation timed out."
            )
            uncertain = dispatched and (
                exc.uncertain
                if isinstance(exc, IntegrationProviderError)
                else snapshot.effect == "external_write"
            )
            return ToolRuntimeResult(
                ok=False,
                data=None,
                summary=message,
                error_code=(
                    "integration_unavailable"
                    if isinstance(exc, IntegrationProviderError) and exc.unauthorized
                    else "tool_deadline_exceeded"
                    if isinstance(exc, TimeoutError) and context.origin == "agent"
                    else "integration_failed"
                ),
                error_message=message,
                outcome="uncertain" if uncertain else "confirmed",
                usage={},
            )
        finally:
            if grant and grant.get("profile_owner"):
                async with get_session_factory()() as db:
                    await release_profile(
                        db,
                        spec["connection_id"],
                        spec["generation"],
                        grant,
                        self.settings,
                    )
