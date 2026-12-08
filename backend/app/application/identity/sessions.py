from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.audit.services import record_audit_log
from app.entities.defaults import utc_now
from app.entities.identity.user import User
from app.infra.db.repositories.identity import users as user_repository
from app.infra.security.auth import hash_refresh_token
from app.schemas.identity.contracts import RefreshSessionResponse


async def list_user_sessions(
    db: AsyncSession,
    user: User,
    refresh_token: str | None = None,
) -> list[RefreshSessionResponse]:
    """
    List a user's active refresh sessions and identify the current session when a refresh token is provided.
    
    Parameters:
    	user (User): The user whose refresh sessions to list.
    	refresh_token (str | None): The refresh token used to identify the current session.
    
    Returns:
    	list[RefreshSessionResponse]: The user's active refresh sessions with current-session indicators.
    """
    current_hash = hash_refresh_token(refresh_token) if refresh_token else None
    sessions = await user_repository.list_refresh_sessions(db, user.id, utc_now())
    return [
        RefreshSessionResponse(
            id=session.id,
            created_at=session.created_at,
            last_used_at=session.last_used_at,
            expires_at=session.expires_at,
            user_agent=session.user_agent,
            ip_address=session.ip_address,
            is_current=current_hash == session.token_hash,
        )
        for session in sessions
    ]


async def revoke_user_session(
    db: AsyncSession,
    user_id: str,
    session_id: str,
    *,
    actor: User | None = None,
) -> None:
    """Revokes a specific refresh session for a user and commits the change.
    
    Parameters:
    	user_id (str): The identifier of the user who owns the session.
    	session_id (str): The identifier of the session to revoke.
    """
    await user_repository.revoke_refresh_session_by_id(db, session_id, user_id)
    if actor is not None:
        record_audit_log(
            db, actor, "user.session.revoke", "user", user_id, user_id,
            details={"session_id": session_id},
        )
    await db.commit()


async def revoke_all_user_sessions(
    db: AsyncSession,
    user_id: str,
    *,
    actor: User | None = None,
) -> None:
    """
    Revoke all refresh sessions belonging to a user.
    
    Parameters:
        user_id (str): Identifier of the user whose sessions should be revoked.
    """
    await user_repository.delete_refresh_sessions_for_user(db, user_id)
    if actor is not None:
        record_audit_log(db, actor, "user.sessions.revoke_all", "user", user_id, user_id)
    await db.commit()


async def revoke_other_user_sessions(
    db: AsyncSession,
    user: User,
    refresh_token: str | None,
) -> None:
    """
    Revoke all refresh sessions for a user except the session associated with the supplied refresh token.
    
    Parameters:
        user (User): The user whose sessions are revoked.
        refresh_token (str | None): The refresh token identifying the session to preserve, if provided.
    """
    current_session_id = None
    if refresh_token:
        current = await user_repository.get_active_refresh_session(
            db, hash_refresh_token(refresh_token), utc_now()
        )
        current_session_id = current.id if current else None
    await user_repository.revoke_other_refresh_sessions(
        db, user.id, current_session_id, utc_now()
    )
    await db.commit()


__all__ = [
    "list_user_sessions",
    "revoke_all_user_sessions",
    "revoke_other_user_sessions",
    "revoke_user_session",
]
