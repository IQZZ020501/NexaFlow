import logging
from datetime import UTC, timedelta

from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.application.email.delivery import (
    dispatch_email_deliveries,
    queue_identity_email,
)
from app.domain.audit.services import record_audit_log
from app.domain.tools.mcp.service import delete_owned_mcp_servers_for_user
from app.domain.uploads.service import queue_upload_cleanups
from app.entities.defaults import utc_now
from app.entities.identity.user import RefreshSession, User
from app.entities.teams.models import Team, TeamMembership
from app.entities.workspaces.models import Workspace, WorkspaceMembership
from app.infra.config.settings import Settings
from app.infra.db.repositories.agent_skills import repository as agent_skill_repository
from app.infra.db.repositories.email import delivery as email_repository
from app.infra.db.repositories.identity import users as user_repository
from app.infra.db.repositories.models import registry as model_repository
from app.infra.db.repositories.teams import repository as team_repository
from app.infra.db.repositories.tools import bindings as tool_bindings_repository
from app.infra.db.repositories.workspaces import repository as workspace_repository
from app.infra.observability.logger import get_logger, log_event
from app.infra.observability.system_log import record_system_log
from app.infra.runtime.validation import (
    normalize_email,
    normalize_name,
    normalize_username,
)
from app.infra.security.agent_rate_limit import (
    LoginRateLimitExceeded,
    LoginRateLimitUnavailable,
    enforce_login_rate_limit,
)
from app.infra.security.auth import (
    create_access_token,
    create_refresh_token,
    hash_password_async,
    hash_refresh_token,
    verify_password_async,
)
from app.schemas.identity.contracts import (
    MembershipResponse,
    MeResponse,
    TokenResponse,
    UserCreateRequest,
    UserPasswordResetResponse,
    UserResponse,
    UserTeamResponse,
    UserUpdateRequest,
    UserWorkspaceResponse,
    user_to_response,
)

logger = get_logger(__name__)
DEFAULT_INITIAL_PASSWORD = "NexaFlow@123.."
# Valid Argon2id hash with the same parameters used for real accounts.
_DUMMY_PASSWORD_HASH = "$argon2id$v=19$m=65536,t=3,p=4$TkYtZHVtbXktc2FsdC0xIQ$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"

def access_token_response(
    user: User, settings: Settings, refresh_token: str
) -> TokenResponse:
    return TokenResponse(
        access_token=create_access_token(
            user.id, settings, hash_refresh_token(refresh_token)
        ),
        expires_in=settings.jwt_expires_minutes * 60,
        must_change_password=user.must_change_password,
    )


async def issue_refresh_session(
    db: AsyncSession,
    user: User,
    settings: Settings,
    *,
    user_agent: str | None = None,
    ip_address: str | None = None,
    enterprise_identity_id: str | None = None,
) -> str:
    """
    Create a refresh session and return its plaintext token.
    
    Parameters:
    	user_agent (str | None): Optional client user-agent metadata.
    	ip_address (str | None): Optional client IP address.
    
    Returns:
    	str: The plaintext refresh token.
    """
    now = utc_now()
    token = create_refresh_token()
    await user_repository.create_refresh_session(
        db,
        RefreshSession(
            user_id=user.id,
            token_hash=hash_refresh_token(token),
            expires_at=now + timedelta(days=settings.refresh_token_expires_days),
            user_agent=user_agent[:512] if user_agent else None,
            ip_address=ip_address,
            last_used_at=now,
            enterprise_identity_id=enterprise_identity_id,
        ),
    )
    return token


async def user_workspaces_by_user_id(
    db: AsyncSession,
    users: list[User],
) -> dict[str, list[UserWorkspaceResponse]]:
    user_ids = [user.id for user in users]
    workspaces_by_user: dict[str, list[UserWorkspaceResponse]] = {
        user_id: [] for user_id in user_ids
    }
    if not user_ids:
        return workspaces_by_user

    for membership, workspace in await user_repository.list_workspace_scope_rows(db, user_ids):
        workspaces_by_user.setdefault(membership.user_id, []).append(
            UserWorkspaceResponse(
                id=workspace.id,
                name=workspace.name,
                is_default=workspace.is_default,
                role=membership.role,
            )
        )
    return workspaces_by_user


async def user_teams_by_user_id(
    db: AsyncSession,
    users: list[User],
) -> dict[str, list[UserTeamResponse]]:
    user_ids = [user.id for user in users]
    teams_by_user: dict[str, list[UserTeamResponse]] = {
        user_id: [] for user_id in user_ids
    }
    if not user_ids:
        return teams_by_user

    for membership, team in await user_repository.list_team_scope_rows(db, user_ids):
        teams_by_user.setdefault(membership.user_id, []).append(
            UserTeamResponse(
                id=team.id,
                workspace_id=team.workspace_id,
                name=team.name,
                is_default=team.is_default,
                role=membership.role,
            )
        )
    return teams_by_user


async def user_to_response_with_scopes(db: AsyncSession, user: User) -> UserResponse:
    workspaces_by_user = await user_workspaces_by_user_id(db, [user])
    teams_by_user = await user_teams_by_user_id(db, [user])
    return user_to_response(
        user,
        workspaces_by_user.get(user.id, []),
        teams_by_user.get(user.id, []),
    )


async def list_users(
    db: AsyncSession,
    limit: int | None = None,
    offset: int = 0,
) -> list[UserResponse]:
    users = await user_repository.list_users(db, limit, offset)
    workspaces_by_user = await user_workspaces_by_user_id(db, users)
    teams_by_user = await user_teams_by_user_id(db, users)
    return [
        user_to_response(
            item,
            workspaces_by_user.get(item.id, []),
            teams_by_user.get(item.id, []),
        )
        for item in users
    ]


async def get_user(db: AsyncSession, user_id: str) -> User:
    user = await user_repository.get_user_by_id(db, user_id)
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "User not found.")
    return user


async def ensure_user_is_not_last_active_workspace_admin(
    db: AsyncSession,
    user: User,
) -> None:
    if not user.is_active:
        return

    admin_workspace_ids = await user_repository.list_admin_workspace_ids_for_user(db, user.id)
    if not admin_workspace_ids:
        return

    active_admin_counts = await user_repository.active_admin_counts_by_workspace(
        db,
        admin_workspace_ids,
    )
    if any(
        active_admin_counts.get(workspace_id, 0) <= 1
        for workspace_id in admin_workspace_ids
    ):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "Workspace must keep at least one active admin.",
        )


async def create_user(
    db: AsyncSession,
    payload: UserCreateRequest,
    actor: User,
) -> UserPasswordResetResponse:
    team_ids = list(dict.fromkeys(payload.team_ids))
    if team_ids and not payload.workspace_id:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Workspace is required when assigning teams.",
        )

    workspace: Workspace | None = None
    teams: list[Team] = []
    if payload.workspace_id:
        workspace = await workspace_repository.get_workspace_by_id(db, payload.workspace_id)
        if workspace is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Workspace not found.")
        if workspace.status != "active":
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Workspace is not active.")

    if team_ids and workspace:
        for team_id in team_ids:
            team = await team_repository.get_team_by_id(db, team_id)
            if team is not None:
                teams.append(team)
        if len(teams) != len(team_ids):
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Team not found.")
        if any(team.workspace_id != workspace.id for team in teams):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "Teams must belong to selected workspace.",
            )

    initial_password = DEFAULT_INITIAL_PASSWORD
    user = User(
        username=normalize_username(payload.username),
        email=normalize_email(payload.email),
        name=normalize_name(payload.name),
        password_hash=await hash_password_async(initial_password),
        initial_password_expires_at=utc_now() + timedelta(hours=24),
        is_global_admin=payload.is_global_admin,
        must_change_password=True,
    )

    try:
        user = await user_repository.create_user(db, user)
        if workspace:
            await user_repository.create_workspace_membership(
                db,
                WorkspaceMembership(
                    workspace_id=workspace.id,
                    user_id=user.id,
                    role="member",
                ),
            )
        for team in teams:
            await user_repository.create_team_membership(
                db,
                TeamMembership(
                    workspace_id=team.workspace_id,
                    team_id=team.id,
                    user_id=user.id,
                    role="member",
                ),
            )
        record_audit_log(
            db,
            actor,
            "user.create",
            "user",
            user.id,
            user.name,
            {
                "username": user.username,
                "email": user.email,
                "is_global_admin": user.is_global_admin,
                "workspace_id": workspace.id if workspace else None,
                "team_ids": [team.id for team in teams],
            },
            workspace_id=workspace.id if workspace else None,
        )
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Username or email already exists.",
        ) from exc

    user = await user_repository.refresh_user(db, user)
    return UserPasswordResetResponse(
        user=await user_to_response_with_scopes(db, user),
        initial_password=initial_password,
    )


async def update_user(
    db: AsyncSession,
    user: User,
    actor: User,
    payload: UserUpdateRequest,
) -> UserResponse:
    locked_user = await user_repository.lock_user(db, user.id)
    if locked_user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "User not found.")
    user = locked_user
    previous_email = user.email
    was_active = user.is_active
    details = payload.model_dump(exclude_none=True)
    if payload.username is not None:
        user.username = normalize_username(payload.username)
    if payload.email is not None:
        user.email = normalize_email(payload.email)
    if payload.name is not None:
        user.name = normalize_name(payload.name)
    if payload.is_global_admin is not None:
        if user.id == actor.id and not payload.is_global_admin:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                "Current user cannot remove own global admin role.",
            )
        user.is_global_admin = payload.is_global_admin
    if payload.is_active is not None:
        if user.id == actor.id and not payload.is_active:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                "Current user cannot be disabled.",
            )
        if not payload.is_active:
            await ensure_user_is_not_last_active_workspace_admin(db, user)
            await user_repository.delete_refresh_sessions_for_user(db, user.id)
        user.is_active = payload.is_active

    if user.email != previous_email or (was_active and not user.is_active):
        now = utc_now()
        await email_repository.invalidate_password_reset_tokens(db, user.id, now)
        await email_repository.delete_password_reset_deliveries(db, user.id)

    record_audit_log(db, actor, "user.update", "user", user.id, user.name, details)

    try:
        user = await user_repository.save_user(db, user)
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Username or email already exists.",
        ) from exc

    user = await user_repository.refresh_user(db, user)
    return await user_to_response_with_scopes(db, user)


async def change_user_password(
    db: AsyncSession,
    user: User,
    actor: User,
    new_password: str,
    settings: Settings,
) -> UserResponse:
    locked_user = await user_repository.lock_user(db, user.id)
    if locked_user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "User not found.")
    user = locked_user
    now = utc_now()
    user.password_hash = await hash_password_async(new_password)
    user.must_change_password = False
    user.initial_password_expires_at = None
    await user_repository.delete_refresh_sessions_for_user(db, user.id)
    await email_repository.invalidate_password_reset_tokens(db, user.id, now)
    await email_repository.delete_password_reset_deliveries(db, user.id)
    user = await user_repository.save_user(db, user)
    record_audit_log(
        db,
        actor,
        "user.change_password",
        "user",
        user.id,
        user.name,
        {"sessions_revoked": True},
    )
    delivery_id = await queue_identity_email(
        db,
        settings,
        kind="password_changed",
        recipient=user.email,
        payload={
            "name": user.name,
            "changed_by": "system administrator",
            "changed_at": now.isoformat(),
        },
        expires_at=now + timedelta(days=7),
        user_id=user.id,
        source_type="user",
        source_id=user.id,
    )
    await db.commit()
    await dispatch_email_deliveries(
        [delivery_id] if delivery_id is not None else [],
        settings,
    )
    user = await user_repository.refresh_user(db, user)
    return await user_to_response_with_scopes(db, user)


async def delete_user_permanently(db: AsyncSession, user: User, actor: User) -> None:
    if user.id == actor.id:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "Current user cannot be deleted.",
        )
    await ensure_user_is_not_last_active_workspace_admin(db, user)
    user = await user_repository.lock_user(db, user.id)
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "User not found.")
    # Bindings are the departed user's own grants, so they go with the account;
    # authored content and history keep the former id as an opaque string.
    tool_bindings_removed = (
        await tool_bindings_repository.delete_application_tool_bindings_bound_by_user(
            db,
            user.id,
        )
    )
    skill_bindings_removed = (
        await agent_skill_repository.delete_agent_skill_bindings_bound_by_user(
            db,
            user.id,
        )
    )
    record_audit_log(
        db,
        actor,
        "user.delete",
        "user",
        user.id,
        user.name,
        {
            "username": user.username,
            "email": user.email,
            "tool_bindings_removed": tool_bindings_removed,
            "agent_skill_bindings_removed": skill_bindings_removed,
        },
    )
    await queue_upload_cleanups(db, uploaded_by_user_id=user.id)
    await delete_owned_mcp_servers_for_user(db, user.id, actor)
    from app.infra.db.repositories.tools.integrations import archive_user_sources

    await archive_user_sources(db, user.id)
    await model_repository.retire_personal_models_for_user(db, user.id)
    await user_repository.delete_user_graph(db, user.id)
    await db.commit()


def _initial_password_expired(user: User) -> bool:
    expires_at = user.initial_password_expires_at
    if not user.must_change_password or expires_at is None:
        return False
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=UTC)
    return expires_at <= utc_now()


async def authenticate_user(
    db: AsyncSession,
    username: str,
    password: str,
    settings: Settings,
    ip_address: str | None = None,
    user_agent: str | None = None,
) -> tuple[TokenResponse, str]:
    """
    Authenticate an active user by username or email and issue access and refresh tokens.
    
    Parameters:
        username (str): The account's username or email address.
    	ip_address (str | None): Client IP address used for rate limiting and session metadata.
    	user_agent (str | None): Client user-agent string stored with the refresh session.
    
    Returns:
    	tuple[TokenResponse, str]: The access-token response and raw refresh token.
    
    Raises:
    	HTTPException: If login attempts are rate-limited, the rate limiter is unavailable, or the credentials are invalid.
    """
    username = normalize_username(username)
    user = await user_repository.get_active_user_by_username(db, username)
    if user is None and "@" in username:
        user = await user_repository.get_active_user_by_email(db, username.lower())
    # Both login identifiers share the account's existing rate-limit bucket.
    rate_limit_username = user.username if user is not None else username.lower()
    try:
        await enforce_login_rate_limit(settings, rate_limit_username, ip_address)
    except LoginRateLimitExceeded as exc:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Too many login attempts.",
            headers={"Retry-After": str(exc.retry_after)},
        ) from exc
    except LoginRateLimitUnavailable as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Login rate limiter is unavailable.",
        ) from exc
    if user is None:
        await verify_password_async(password, _DUMMY_PASSWORD_HASH)
    if (
        user is None
        or not await verify_password_async(password, user.password_hash)
        or _initial_password_expired(user)
    ):
        log_event(
            logger,
            logging.WARNING,
            "Login failed.",
            username=username,
            ip_address=ip_address or "",
            reason="invalid_credentials",
        )
        record_system_log(
            db,
            level="warning",
            event="auth.login_failed",
            message="Login failed.",
            path="/api/v1/auth/login",
            method="POST",
            status_code=status.HTTP_401_UNAUTHORIZED,
            user_id=user.id if user else None,
            username=username,
            ip_address=ip_address,
            details={"username": username},
        )
        await db.commit()
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid credentials.")

    refresh_token = await issue_refresh_session(
        db,
        user,
        settings,
        ip_address=ip_address,
        user_agent=user_agent,
    )
    await db.commit()
    log_event(
        logger,
        logging.INFO,
        "Login succeeded.",
        user_id=user.id,
        username=user.username,
        ip_address=ip_address or "",
    )
    return access_token_response(user, settings, refresh_token), refresh_token


async def refresh_access_token(
    db: AsyncSession,
    refresh_token: str,
    settings: Settings,
) -> tuple[TokenResponse, str]:
    """
    Issue a new access token for a valid refresh token and active user.
    
    Parameters:
        refresh_token (str): Refresh token to validate.
        settings (Settings): Application settings used to configure the access token.
    
    Returns:
        Access token response and the new refresh token.
    
    Raises:
        HTTPException: With status 401 when the refresh token is invalid or the user is inactive.
    """
    now = utc_now()
    token_hash = hash_refresh_token(refresh_token)
    session = await user_repository.get_active_refresh_session(db, token_hash, now, lock=True)
    if session is None:
        reused = await user_repository.revoke_refresh_session_for_reused_token(
            db, token_hash, now
        )
        if reused:
            session_id, user_id = reused
            record_system_log(
                db,
                level="warning",
                event="auth.refresh_token_reused",
                message="A rotated refresh token was reused. Its session was revoked.",
                user_id=user_id,
                details={"session_id": session_id},
            )
            await db.commit()
        log_event(logger, logging.WARNING, "Refresh token rejected.", reason="invalid_token")
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid refresh token.")

    user = await user_repository.get_user_by_id(db, session.user_id)
    if user is None or not user.is_active:
        log_event(
            logger,
            logging.WARNING,
            "Refresh token rejected.",
            reason="user_inactive",
            user_id=session.user_id,
        )
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid refresh token.")
    await user_repository.remember_rotated_refresh_token(db, session)
    replacement = create_refresh_token()
    session.token_hash = hash_refresh_token(replacement)
    session.last_used_at = now
    await user_repository.save_refresh_session(db, session)
    await db.commit()
    log_event(
        logger,
        logging.INFO,
        "Refresh token accepted.",
        user_id=user.id,
        username=user.username,
    )
    return access_token_response(user, settings, replacement), replacement


async def revoke_refresh_token(db: AsyncSession, refresh_token: str | None) -> None:
    if refresh_token:
        await user_repository.delete_refresh_session(db, hash_refresh_token(refresh_token))
    await db.commit()


async def change_password(
    db: AsyncSession,
    user: User,
    new_password: str,
    settings: Settings,
    current_password: str | None = None,
    *,
    ip_address: str | None = None,
    user_agent: str | None = None,
) -> str:
    """
    Change the user's password and issue a new refresh token.
    
    Parameters:
    	current_password (str | None): The user's existing password for verification.
    	new_password (str): The replacement password.
    	ip_address (str | None): The client IP address associated with the new session.
    	user_agent (str | None): The client user agent associated with the new session.
    
    Returns:
    	str: The newly issued refresh token.
    
    Raises:
    	HTTPException: If the current password is invalid or the new password matches the existing password.
    """
    if (
        not current_password
        or not await verify_password_async(current_password, user.password_hash)
        or _initial_password_expired(user)
    ):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Current password is invalid.")
    if await verify_password_async(new_password, user.password_hash):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "New password must be different.")
    pre_lock_hash = user.password_hash
    new_password_hash = await hash_password_async(new_password)

    locked_user = await user_repository.lock_user(db, user.id)
    if locked_user is None or not locked_user.is_active:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid token.")
    user = locked_user
    if user.password_hash != pre_lock_hash:
        if (
            not await verify_password_async(current_password, user.password_hash)
            or _initial_password_expired(user)
        ):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Current password is invalid.")
        if await verify_password_async(new_password, user.password_hash):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "New password must be different.")

    now = utc_now()
    user.password_hash = new_password_hash
    user.must_change_password = False
    user.initial_password_expires_at = None
    await user_repository.delete_refresh_sessions_for_user(db, user.id)
    await email_repository.invalidate_password_reset_tokens(db, user.id, now)
    await email_repository.delete_password_reset_deliveries(db, user.id)
    user = await user_repository.save_user(db, user)
    refresh_token = await issue_refresh_session(
        db,
        user,
        settings,
        ip_address=ip_address,
        user_agent=user_agent,
    )
    delivery_id = await queue_identity_email(
        db,
        settings,
        kind="password_changed",
        recipient=user.email,
        payload={
            "name": user.name,
            "changed_by": "account settings",
            "changed_at": now.isoformat(),
        },
        expires_at=now + timedelta(days=7),
        user_id=user.id,
        source_type="user",
        source_id=user.id,
    )
    record_audit_log(
        db,
        user,
        "user.change_password",
        "user",
        user.id,
        user.name,
        {"sessions_revoked": True},
    )
    await db.commit()
    await dispatch_email_deliveries(
        [delivery_id] if delivery_id is not None else [],
        settings,
    )
    log_event(
        logger,
        logging.INFO,
        "Password changed.",
        user_id=user.id,
        username=user.username,
    )
    return refresh_token


async def get_me(db: AsyncSession, user: User) -> MeResponse:
    membership_list = await user_repository.list_workspace_memberships_for_user(db, user.id)
    return MeResponse(
        user=await user_to_response_with_scopes(db, user),
        memberships=[
            MembershipResponse(workspace_id=item.workspace_id, role=item.role)
            for item in membership_list
        ],
    )


async def find_user_by_identity(db: AsyncSession, username: str, email: str) -> User | None:
    username = normalize_username(username)
    email = normalize_email(email)
    users = await user_repository.find_users_by_identity(db, username, email)
    if not users:
        return None
    if len(users) == 1 and users[0].username == username and users[0].email == email:
        return users[0]
    raise HTTPException(
        status.HTTP_409_CONFLICT,
        "Username and email must identify the same user.",
    )


__all__ = [
    "authenticate_user",
    "change_password",
    "change_user_password",
    "create_user",
    "delete_user_permanently",
    "get_me",
    "get_user",
    "list_users",
    "refresh_access_token",
    "revoke_refresh_token",
    "update_user",
]
