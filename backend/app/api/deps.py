import logging
from collections.abc import Awaitable, Callable
from typing import Annotated

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.application.workspaces.service import WorkspaceContext, build_workspace_context
from app.entities.defaults import utc_now
from app.entities.identity.user import User
from app.infra.config.settings import Settings
from app.infra.db.repositories.identity import users as user_repository
from app.infra.db.repositories.teams import repository as team_repository
from app.infra.db.session import get_db
from app.infra.observability.logger import get_logger, log_event
from app.infra.security.auth import decode_access_session

logger = get_logger(__name__)

bearer_scheme = HTTPBearer(auto_error=False)


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


async def get_current_user(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> User:
    if credentials is None:
        log_event(logger, logging.WARNING, "Authentication failed.", reason="missing_token")
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Authentication required.")

    access_session = decode_access_session(credentials.credentials, settings)
    if access_session is None:
        log_event(logger, logging.WARNING, "Authentication failed.", reason="invalid_token")
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid token.")
    user_id, session_token_hash = access_session

    session_pair = await user_repository.get_active_refresh_session_with_user(
        db, session_token_hash, utc_now()
    )
    if session_pair is None:
        log_event(logger, logging.WARNING, "Authentication failed.", reason="revoked_session")
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid token.")
    session, user = session_pair
    if session.user_id != user_id:
        log_event(logger, logging.WARNING, "Authentication failed.", reason="revoked_session")
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid token.")
    if not user.is_active:
        log_event(
            logger,
            logging.WARNING,
            "Authentication failed.",
            reason="user_inactive",
            user_id=user_id,
        )
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid token.")
    return user


async def require_password_changed(
    user: Annotated[User, Depends(get_current_user)],
) -> User:
    if user.must_change_password:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Password change required.")
    return user


async def require_global_admin(
    user: Annotated[User, Depends(require_password_changed)],
) -> User:
    if not user.is_global_admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Global admin required.")
    return user


async def get_workspace_context_from_path(
    workspace_id: str,
    user: Annotated[User, Depends(require_password_changed)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WorkspaceContext:
    return await build_workspace_context(db, user, workspace_id)


def require_workspace_path_role(
    roles: set[str],
) -> Callable[[WorkspaceContext], Awaitable[WorkspaceContext]]:
    async def dependency(
        context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    ) -> WorkspaceContext:
        return require_context_role(context, roles)

    return dependency


def require_context_role(
    context: WorkspaceContext,
    roles: set[str],
) -> WorkspaceContext:
    if context.membership_role not in roles:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Workspace role required.")
    return context


async def require_team_admin_or_workspace_admin(
    team_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WorkspaceContext:
    if context.membership_role == "admin":
        return context
    membership = await team_repository.get_team_membership(db, team_id, context.user.id)
    if (
        membership is not None
        and membership.workspace_id == context.workspace.id
        and membership.role == "admin"
    ):
        return context
    raise HTTPException(status.HTTP_403_FORBIDDEN, "Team admin role required.")


AppSettingsDep = Annotated[Settings, Depends(get_settings)]
DbSessionDep = Annotated[AsyncSession, Depends(get_db)]
CurrentUserDep = Annotated[User, Depends(require_password_changed)]
GlobalAdminDep = Annotated[User, Depends(require_global_admin)]
WorkspaceAdminContextDep = Annotated[
    WorkspaceContext,
    Depends(require_workspace_path_role({"admin"})),
]
