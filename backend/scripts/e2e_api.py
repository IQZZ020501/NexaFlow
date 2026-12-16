"""Start a disposable API for browser end-to-end tests."""

import asyncio
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import tests.support  # noqa: F401 -- initialize isolated defaults before importing app.main
import uvicorn
from tests.agents.agents import agent_model_server, model_payload

from app.application.models.service import create_registered_model
from app.application.workspaces.service import create_workspace
from app.entities.identity.user import User
from app.entities.workspaces.models import WorkspaceMembership
from app.infra.bootstrap.seed import seed_bootstrap_admin
from app.infra.config.settings import Settings
from app.infra.db.base import Base
from app.infra.db.repositories.identity import users
from app.infra.db.session import get_engine, get_session_factory
from app.infra.security.auth import hash_password
from app.main import create_app
from app.schemas.models.contracts import RegisteredModelCreateRequest
from app.schemas.workspaces.contracts import WorkspaceCreateRequest


async def seed_workflow_workspace(settings: Settings, model_url: str) -> None:
    """Give a regular member a shared local model without using the admin's session."""
    async with get_session_factory()() as db:
        await seed_bootstrap_admin(db, settings)
        admin = await users.get_active_user_by_username(
            db, settings.bootstrap_admin_username
        )
        if admin is None:
            raise RuntimeError("Browser test admin was not created.")
        created = await create_workspace(
            db,
            WorkspaceCreateRequest(name="Browser Workspace", admin_user_id=admin.id),
            admin,
        )
        workspace_id = created.workspace.id
        await create_registered_model(
            db,
            workspace_id,
            RegisteredModelCreateRequest.model_validate(
                model_payload(model_url, "Browser Model")
            ),
            admin,
            settings,
        )
        member = await users.create_user(
            db,
            User(
                username="browser-member",
                email="browser-member@example.invalid",
                name="Browser Member",
                password_hash=hash_password("Browser-Member-Test-1234!"),
                must_change_password=False,
            ),
        )
        await users.create_workspace_membership(
            db,
            WorkspaceMembership(
                workspace_id=workspace_id, user_id=member.id, role="member"
            ),
        )
        await db.commit()


async def main() -> None:
    with (
        TemporaryDirectory(prefix="nexaflow-browser-test-") as workdir,
        agent_model_server() as model_url,
    ):
        settings = Settings(
            database_url=f"sqlite+aiosqlite:///{workdir}/test.db",
            environment="test",
            bootstrap_admin_username="browser-admin",
            bootstrap_admin_email="browser-admin@example.invalid",
            bootstrap_admin_name="Browser Admin",
            bootstrap_admin_password="Browser-Initial-Test-1234!",
            jwt_secret_key="browser-test-jwt-key-with-at-least-32-characters",
            model_secret_key="browser-test-model-key-with-at-least-32-characters",
            public_app_url="http://127.0.0.1:3181",
            knowledge_storage_dir=Path(workdir) / "uploads",
            qdrant_url=":memory:",
            celery_task_always_eager=True,
            celery_broker_url=os.environ.get(
                "NEXAFLOW_E2E_REDIS_URL", "redis://127.0.0.1:6379/15"
            ),
        )
        app = create_app(settings)
        async with get_engine().begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        await seed_workflow_workspace(settings, model_url)
        server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=8131))
        await server.serve()


if __name__ == "__main__":
    asyncio.run(main())
