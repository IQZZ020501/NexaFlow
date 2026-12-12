"""Global administrator settings for sandbox network access."""

from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.audit.services import record_audit_log
from app.entities.governance.models import SandboxNetworkSettings
from app.entities.identity.user import User
from app.infra.config.settings import Settings
from app.infra.db.repositories.governance import network
from app.infra.execution.network import NODE_PACKAGE_DOMAINS, PYTHON_PACKAGE_DOMAINS
from app.ports.integrations import CLI_DOMAINS
from app.schemas.governance.contracts import (
    NetworkPolicyResponse,
    NetworkPolicyUpdate,
    NetworkRule,
)

_CONFLICT = "Network policy changed. Reload and try again."


def _response(settings, policy):
    return NetworkPolicyResponse(
        revision=policy.revision,
        rules=[
            NetworkRule(domain=domain, action=action)
            for domain, action in sorted(policy.rules.items())
        ],
        execution_enabled=settings.execution_enabled,
        command_network=settings.opensandbox_command_network,
        command_domains=list(settings.opensandbox_command_domains),
        deployment_egress=list(settings.opensandbox_egress_domains),
        package_domains={
            "python": list(PYTHON_PACKAGE_DOMAINS),
            "node": list(NODE_PACKAGE_DOMAINS),
        },
        integration_domains={
            provider: {purpose: list(domains) for purpose, domains in groups.items()}
            for provider, groups in CLI_DOMAINS.items()
        },
    )


async def get_network_policy(
    db: AsyncSession, settings: Settings
) -> NetworkPolicyResponse:
    return _response(settings, await network.get(db))


async def update_network_policy(
    db: AsyncSession,
    settings: Settings,
    actor: User,
    payload: NetworkPolicyUpdate,
) -> NetworkPolicyResponse:
    current = await network.get(db)
    if current.revision != payload.revision:
        raise HTTPException(409, _CONFLICT)
    policy = SandboxNetworkSettings(
        revision=current.revision + 1,
        rules={rule.domain: rule.action for rule in payload.rules},
        updated_by_user_id=actor.id,
    )
    try:
        if not await network.save(db, policy):
            raise HTTPException(409, _CONFLICT)
    except IntegrityError as exc:
        # Two administrators can race to save the first (previously empty) policy.
        await db.rollback()
        raise HTTPException(409, _CONFLICT) from exc
    record_audit_log(
        db,
        actor,
        "sandbox.network_policy.update",
        "sandbox_network_settings",
        policy.id,
        "Sandbox network policy",
        details={
            "revision": policy.revision,
            "previous_network_rules": current.rules,
            "network_rules": policy.rules,
        },
    )
    await db.commit()
    return _response(settings, policy)
