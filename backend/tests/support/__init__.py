import asyncio
import json
import os
import shutil
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

import httpx2
from fastapi.testclient import TestClient
from sqlalchemy import text

BOOTSTRAP_ADMIN_PASSWORD = "NexaFlow@123."
ADMIN_PASSWORD = "NexaFlow@12345."
RESEARCH_PASSWORD = "Research@12345."

os.environ.update(
    {
        "DATABASE_URL": "sqlite+aiosqlite:///:memory:",
        "JWT_SECRET_KEY": "test-secret-for-app-smoke-suite",
        "MODEL_SECRET_KEY": "test-model-secret-for-app-smoke-suite",
        "BOOTSTRAP_ADMIN_USERNAME": "admin",
        "BOOTSTRAP_ADMIN_EMAIL": "admin@app.local",
        "BOOTSTRAP_ADMIN_NAME": "NexaFlow Admin",
        "BOOTSTRAP_ADMIN_PASSWORD": BOOTSTRAP_ADMIN_PASSWORD,
        "ENVIRONMENT": "test",
        "CELERY_TASK_ALWAYS_EAGER": "true",
        # Broad eager suites leave inert queued fixtures between scenarios.
        # Tight shared limits are exercised by agents.admission and harness_load.
        "RUN_CONCURRENCY": "1000",
        "RUN_WORKSPACE_CONCURRENCY": "1000",
        "RUN_CONSUMER_CONCURRENCY": "1000",
        "QDRANT_URL": ":memory:",
        "CELERY_BROKER_URL": os.environ.get(
            "CELERY_BROKER_URL", "redis://localhost:6379/0"
        ),
        "OPENSANDBOX_URL": os.environ.get("OPENSANDBOX_URL") or "http://127.0.0.1:8088",
        "OPENSANDBOX_API_KEY": os.environ.get("OPENSANDBOX_API_KEY") or "test-opensandbox-key",
        "OPENSANDBOX_IMAGE": "nexaflow/execution:local",
        "OPENSANDBOX_EGRESS_DOMAINS": "",
        "KNOWLEDGE_STORAGE_DIR": os.environ.get(
            "KNOWLEDGE_STORAGE_DIR", "/tmp/app-test-knowledge-storage"
        ),
    }
)

from app.domain.memories import models as memory_models  # noqa: F401
from app.domain.projects import models as project_models  # noqa: F401
from app.infra.config.settings import Settings
from app.infra.db.base import Base
from app.infra.db.session import get_engine
from app.main import create_app


def auth_headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def run_stream_events(response: httpx2.Response) -> list[dict]:
    """Check the framing and event names on a complete Run SSE response."""
    assert response.headers["content-type"].partition(";")[0] == "text/event-stream"
    assert response.headers["x-accel-buffering"] == "no"
    assert "no-transform" in response.headers["cache-control"]
    body = response.text.replace("\r\n", "\n")
    assert body.endswith("\n\n")
    events = []
    for frame in body[:-2].split("\n\n"):
        if frame.startswith(":"):
            continue
        name, data = frame.split("\n")
        assert data.startswith("data: ")
        event = json.loads(data.removeprefix("data: "))
        assert name == f"event: {event['type']}"
        events.append(event)
    return events


def settings() -> Settings:
    return Settings(
        database_url="sqlite+aiosqlite:///:memory:",
        jwt_secret_key="test-secret-for-app-smoke-suite",
        model_secret_key="test-model-secret-for-app-smoke-suite",
        knowledge_storage_dir=Path(os.environ["KNOWLEDGE_STORAGE_DIR"]),
        qdrant_url=":memory:",
        celery_broker_url=os.environ["CELERY_BROKER_URL"],
        celery_task_always_eager=True,
        run_concurrency=1000,
        run_workspace_concurrency=1000,
        run_consumer_concurrency=1000,
        bootstrap_admin_username="admin",
        bootstrap_admin_email="admin@app.local",
        bootstrap_admin_name="NexaFlow Admin",
        bootstrap_admin_password=BOOTSTRAP_ADMIN_PASSWORD,
        opensandbox_api_key=os.environ.get("OPENSANDBOX_API_KEY", "test-opensandbox-key"),
        environment="test",
    )


class _PermissiveRateLimitRedis:
    async def eval(self, *_args):
        return [1, 1, 60, 60]


class _PermissiveEnterpriseLoginRedis:
    async def eval(self, *_args):
        return [1, 60]


@contextmanager
def test_client() -> Iterator[TestClient]:
    runtime_settings = settings()
    shutil.rmtree(runtime_settings.knowledge_storage_dir, ignore_errors=True)
    app = create_app(runtime_settings)

    async def create_schema() -> None:
        async with get_engine().begin() as connection:
            await connection.execute(text("PRAGMA foreign_keys=ON"))
            await connection.run_sync(Base.metadata.create_all)

    asyncio.run(create_schema())

    with patch(
        "app.infra.security.agent_rate_limit._rate_limit_redis",
        return_value=_PermissiveRateLimitRedis(),
    ), patch(
        "app.infra.security.enterprise_login_rate_limit._client",
        _PermissiveEnterpriseLoginRedis(),
    ), TestClient(app) as client:
        yield client


def login(client: TestClient, username: str, password: str) -> dict:
    response = client.post(
        "/api/v1/auth/login",
        json={"username": username, "password": password},
    )
    assert response.status_code == 200, response.text
    return response.json()


def activate_user(
    client: TestClient,
    username: str,
    current_password: str,
    new_password: str,
) -> str:
    payload = login(client, username, current_password)
    assert payload["must_change_password"] is True
    token = payload["access_token"]

    changed = client.post(
        "/api/v1/auth/change-password",
        headers=auth_headers(token),
        json={
            "current_password": current_password,
            "new_password": new_password,
        },
    )
    assert changed.status_code == 204, changed.text

    payload = login(client, username, new_password)
    assert payload["must_change_password"] is False
    return payload["access_token"]


def create_active_user(
    client: TestClient,
    admin_token: str,
    username: str,
    new_password: str = RESEARCH_PASSWORD,
) -> tuple[str, str]:
    created = client.post(
        "/api/v1/admin/users",
        headers=auth_headers(admin_token),
        json={
            "username": username,
            "email": f"{username}@example.com",
            "name": username,
        },
    )
    assert created.status_code == 201, created.text
    payload = created.json()
    token = activate_user(
        client,
        username,
        payload["initial_password"],
        new_password,
    )
    return payload["user"]["id"], token


def activate_admin(client: TestClient) -> tuple[str, str]:
    admin_token = activate_user(client, "admin", BOOTSTRAP_ADMIN_PASSWORD, ADMIN_PASSWORD)
    me = client.get("/api/v1/auth/me", headers=auth_headers(admin_token))
    assert me.status_code == 200, me.text
    assert me.json()["memberships"] == []
    assert me.json()["user"]["teams"] == []
    assert me.json()["user"]["workspaces"] == []

    created = client.post(
        "/api/v1/workspaces",
        headers=auth_headers(admin_token),
        json={
            "name": "Test Workspace",
            "admin_user_id": me.json()["user"]["id"],
        },
    )
    assert created.status_code == 201, created.text
    return admin_token, created.json()["workspace"]["id"]
