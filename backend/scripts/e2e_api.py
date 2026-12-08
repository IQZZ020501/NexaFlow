"""Start a disposable API for browser end-to-end tests."""

import asyncio
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import tests.support  # noqa: F401 -- initialize isolated defaults before importing app.main
import uvicorn

from app.infra.config.settings import Settings
from app.infra.db.base import Base
from app.infra.db.session import get_engine
from app.main import create_app


async def main() -> None:
    with TemporaryDirectory(prefix="nexaflow-browser-test-") as workdir:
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
            celery_broker_url=os.environ.get(
                "NEXAFLOW_E2E_REDIS_URL", "redis://127.0.0.1:6379/15"
            ),
        )
        app = create_app(settings)
        async with get_engine().begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=8131))
        await server.serve()


if __name__ == "__main__":
    asyncio.run(main())
