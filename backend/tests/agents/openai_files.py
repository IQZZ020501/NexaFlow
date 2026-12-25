"""Inline attachments use the published API's permissions and one-use cleanup."""

import asyncio
import base64
import json
from unittest.mock import patch

from fastapi import HTTPException
from sqlalchemy import select
from tests.agents.chat_completions import PATH as CHAT
from tests.agents.chat_completions import publish
from tests.models.llm import ModelTestHandler, model_payload, model_test_server
from tests.support import activate_admin, auth_headers, settings, test_client
from tests.workflows.workflows import graph

from app.domain.uploads.service import run_upload_storage_cleanup
from app.domain.workflows.models import WorkflowUpload, WorkflowUploadStorageCleanup
from app.infra.db.session import get_session_factory

RESPONSES = "/v1/responses"
NOTE = b"Meet at 11 on Tuesday"
PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XhR6WQAAAABJRU5ErkJggg=="


def document(path, filename="note.txt", data=base64.b64encode(NOTE).decode()):
    file = {"filename": filename, "file_data": data}
    if path == CHAT:
        return {"type": "file", "file": file}
    return {"type": "input_file", **file}


def image(path, url=PNG):
    if path == CHAT:
        return {"type": "image_url", "image_url": {"url": url}}
    return {"type": "input_image", "image_url": url}


def submit(client, path, model, token, *parts, status=200, **options):
    text = {"type": "text" if path == CHAT else "input_text", "text": "Read this"}
    messages = [{"role": "user", "content": [text, *parts]}]
    response = client.post(
        path,
        headers=auth_headers(token),
        json={
            "model": model,
            "messages" if path == CHAT else "input": messages,
            **options,
        },
    )
    assert response.status_code == status, response.text
    return response.json()


async def clean(expected):
    async with get_session_factory()() as db:
        assert await db.scalar(select(WorkflowUpload.id)) is None
        ids = list(await db.scalars(select(WorkflowUploadStorageCleanup.id)))
    assert len(ids) == expected, ids
    for cleanup_id in ids:
        await run_upload_storage_cleanup(cleanup_id, settings())
    storage = settings().knowledge_storage_dir
    assert storage is not None
    assert not any(file.is_file() for file in (storage / "workflow-uploads").rglob("*"))


def enable_workflow_files(client, workspace, admin, workflow):
    updated = client.patch(
        f"{workspace}/agents/{workflow}",
        headers=admin,
        json={
            "interaction_config": {
                "file_upload": True,
                "file_upload_setting": {"file_upload_type": ["document"]},
            }
        },
    )
    assert updated.status_code == 200, updated.text
    base = f"{workspace}/workflows/{workflow}"
    definition = graph()
    definition["nodes"][1]["data"] = {
        "type": "document-extract-node",
        "title": "Read",
        "config": {"document_list": "{{start.files}}"},
    }
    definition["nodes"][-1]["data"]["config"]["outputs"] = {
        "result": "{{value.content}}"
    }
    saved = client.put(
        f"{base}/definition",
        headers=admin,
        json={"expected_revision": 2, "graph": definition},
    )
    assert saved.status_code == 200, saved.text
    published = client.post(f"{base}/publish", headers=admin)
    assert published.status_code == 201, published.text


def run():
    with test_client() as client, model_test_server() as model_base:
        login, workspace_id = activate_admin(client)
        admin = auth_headers(login)
        workspace = f"/api/v1/workspaces/{workspace_id}"
        model = client.post(
            f"{workspace}/models", headers=admin, json=model_payload(model_base)
        )
        assert model.status_code == 201, model.text
        model_id = model.json()["id"]
        agent, key, _ = publish(client, workspace, admin, model_id, "agent")
        workflow, other, _ = publish(client, workspace, admin, model_id, "workflow")

        submit(client, CHAT, workflow, other, document(CHAT), status=409)
        enable_workflow_files(client, workspace, admin, workflow)

        for path in (RESPONSES, CHAT):
            submit(client, path, agent, other, document(path), status=401)
            for part in (
                document(path, "folder/note.txt"),
                document(path, "archive.zip"),
                document(path, data="%%%="),
                image(path, "https://example.invalid/remote.png"),
                image(path, "data:image/png;base64,YWJj"),
                image(path),
            ):
                submit(client, path, agent, key, part, status=400)
            submit(client, path, agent, key, *[document(path)] * 11, status=400)
            with patch("app.schemas.openai_files.MAX_FILE_BYTES", len(NOTE) - 1):
                submit(client, path, agent, key, document(path), status=400)
            with patch("app.schemas.openai_files.MAX_TOTAL_BYTES", len(NOTE)):
                submit(
                    client, path, agent, key, document(path), document(path), status=400
                )
            submit(client, path, workflow, other, image(path), status=400)
            text = {"type": "text" if path == CHAT else "input_text", "text": "Earlier"}
            early = [
                {"role": "user", "content": [text, document(path)]},
                {"role": "user", "content": "Read this"},
            ]
            submit(
                client,
                path,
                agent,
                key,
                status=400,
                **{"messages" if path == CHAT else "input": early},
            )
            asyncio.run(clean(0))

            submit(client, path, agent, key, document(path, "bad.pdf"), status=400)
            asyncio.run(clean(1))

            ModelTestHandler.calls.clear()
            submitted = submit(client, path, agent, key, document(path))
            sent = json.dumps(ModelTestHandler.calls)
            assert NOTE.decode() in sent and "note.txt" in sent
            assert base64.b64encode(NOTE).decode() not in sent
            url = "data:text/plain;base64," + base64.b64encode(NOTE).decode()
            result = submit(client, path, workflow, other, document(path, data=url))
            assert NOTE.decode() in json.dumps(result), result
            asyncio.run(clean(2))

            if path == CHAT:
                submitted = submit(client, path, agent, key, interactive=True)
            previous = (
                "previous_completion_id" if path == CHAT else "previous_response_id"
            )
            link = {previous: submitted["id"]}
            with patch(
                "app.application.agents.access.service.prepare_agent_run",
                side_effect=HTTPException(409, "Admission failed."),
            ):
                submit(client, path, agent, key, document(path), status=409, **link)
            asyncio.run(clean(1))
            follow = submit(client, path, agent, key, document(path), **link)
            assert follow[previous] == submitted["id"]
            submit(client, path, agent, key, document(path), status=409, **link)
            asyncio.run(clean(1))

        for visibility in ("personal", "workspace"):
            vision = client.post(
                f"{workspace}/models",
                headers=admin,
                json={
                    **model_payload(model_base),
                    "name": f"Vision {visibility}",
                    "model_name": f"vision-{visibility}",
                    "model_type": "VISION",
                    "visibility": visibility,
                },
            )
            assert vision.status_code == 201, vision.text
            ModelTestHandler.calls.clear()
            for path in (CHAT, RESPONSES):
                submit(
                    client,
                    path,
                    agent,
                    key,
                    image(path),
                    status=200 if visibility == "workspace" else 400,
                )
            if visibility == "personal":
                assert not ModelTestHandler.calls
            else:
                assert "vision-workspace" in json.dumps(ModelTestHandler.calls)
                assert "vision-personal" not in json.dumps(ModelTestHandler.calls)
                assert PNG in json.dumps(ModelTestHandler.calls)
        asyncio.run(clean(2))


if __name__ == "__main__":
    run()
