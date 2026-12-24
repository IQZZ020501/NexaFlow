"""Portable .nf drafts and copies use owner access and fresh resource bindings."""

import asyncio
import json
from copy import deepcopy
from dataclasses import replace
from hashlib import sha256
from unittest.mock import patch

from fastapi.testclient import TestClient
from tests.agents.agents import agent_model_server, create_workspace_user, model_payload
from tests.platform.workspaces import seed_member_model
from tests.support import (
    activate_admin,
    activate_user,
    auth_headers,
    settings,
    test_client,
)
from tests.workflows.workflows import graph

from app.infra.security import keyring
from app.infra.security.application_file import (
    pack_application_file,
    unpack_application_file,
)


def upload(data: bytes, name: str = "draft.nf") -> dict[str, tuple[str, bytes, str]]:
    return {"file": (name, data, "application/octet-stream")}


def packed(document: dict) -> dict[str, tuple[str, bytes, str]]:
    return upload(pack_application_file(json.dumps(document).encode()))


def check_invalid_files(
    client: TestClient, apps: str, headers: dict[str, str], data: bytes
) -> None:
    plaintext = unpack_application_file(data)
    before = client.get(apps, headers=headers).json()
    for path in (f"{apps}/import", f"{apps}/import/preview"):
        assert client.post(path, files=upload(data)).status_code == 401
        assert (
            client.post(path, headers=headers, json=json.loads(plaintext)).status_code
            == 422
        )
        for files in (
            upload(data, "draft.json"),
            upload(data, "draft.nf.zip"),
            upload(plaintext),
            upload(b""),
            upload(data[:8] + b"\x03" + data[9:]),
            upload(data[:10] + bytes([data[10] ^ 1]) + data[11:]),
            upload(data[:-1]),
            upload(data[:-1] + bytes([data[-1] ^ 1])),
            upload(data + b" "),
            upload(data.replace(b"User instructions", b"More instructions")),
            upload(pack_application_file(b"not json")),
        ):
            response = client.post(path, headers=headers, files=files)
            assert response.status_code == 422, response.text
            assert (
                response.json()["detail"]
                == "Invalid or damaged NexaFlow application file."
            )
        too_large = client.post(
            path, headers=headers, files=upload(bytes(8 * 1024 * 1024 + 1))
        )
        assert too_large.status_code == 413, too_large.text
    assert client.get(apps, headers=headers).json() == before


def create_models(
    client: TestClient, root: str, headers: dict[str, str], api_base: str
) -> tuple[str, str]:
    model = client.post(f"{root}/models", headers=headers, json=model_payload(api_base))
    assert model.status_code == 201, model.text
    image = client.post(
        f"{root}/models",
        headers=headers,
        json={
            "name": "Image Model",
            "provider": "model_openai_provider",
            "provider_type": "openai_compatible",
            "model_type": "IMAGE",
            "model_name": "gpt-image-1",
            "credential": {"api_base": api_base, "api_key": "sk-image-test"},
        },
    )
    assert image.status_code == 201, image.text
    return model.json()["id"], image.json()["id"]


def create_resources(
    client: TestClient, root: str, headers: dict[str, str], name: str
) -> tuple[str, dict[str, str]]:
    kb = client.post(f"{root}/knowledge-bases", headers=headers, json={"name": name})
    assert kb.status_code == 201, kb.text
    catalog = client.get(f"{root}/tools", headers=headers)
    tool = next(
        entry for entry in catalog.json() if entry["function_name"] == "pdf_skill"
    )
    return kb.json()["id"], {
        "tool_id": tool["id"],
        "version_id": tool["current_version_id"],
    }


def source_deployment() -> dict[str, bytes]:
    exported_files: dict[str, bytes] = {}
    with test_client() as client, agent_model_server() as api_base:
        token, workspace = activate_admin(client)
        headers = auth_headers(token)
        root = f"/api/v1/workspaces/{workspace}"
        apps = f"{root}/agents"
        model_id, image_id = create_models(client, root, headers, api_base)
        member, password = create_workspace_user(client, token, workspace)
        viewer = auth_headers(
            activate_user(client, "agent-member", password, "TransferMember@123!")
        )

        destination = client.post(
            "/api/v1/workspaces",
            headers=headers,
            json={"admin_user_id": member, "name": "Destination"},
        )
        assert destination.status_code == 201, destination.text
        destination_id = destination.json()["workspace"]["id"]
        target = f"/api/v1/workspaces/{destination_id}"
        replacement = asyncio.run(seed_member_model(destination_id, member))
        knowledge_id, tool = create_resources(client, root, headers, "Project")
        tools = [tool]

        for kind in ("agent", "workflow"):
            source = client.post(
                apps,
                headers=headers,
                json={
                    "name": kind,
                    "app_type": kind,
                    "model_id": model_id,
                    "image_model_id": image_id if kind == "agent" else None,
                    "knowledge_base_ids": [knowledge_id] if kind == "agent" else [],
                    "tools": tools if kind == "agent" else [],
                    "instructions": "User instructions",
                    "interaction_config": {"prologue": "Welcome"},
                },
            )
            assert source.status_code == 201, source.text
            key = source.json()["id"]
            path = f"{apps}/{key}"
            grant = client.put(
                f"{path}/permissions/{member}",
                headers=headers,
                json={"permission": "view"},
            )
            assert grant.status_code == 200, grant.text
            assert client.get(f"{path}/export", headers=viewer).status_code == 403
            assert client.post(f"{path}/clone", headers=viewer).status_code == 403

            expected_graph = None
            if kind == "workflow":
                definition = f"{root}/workflows/{key}/definition"
                blank = client.post(
                    f"{path}/clone", headers=headers, json={"name": "Blank"}
                )
                assert blank.status_code == 201, blank.text
                saved = client.put(
                    definition,
                    headers=headers,
                    json={"graph": graph(condition=True), "expected_revision": 1},
                )
                assert saved.status_code == 200, saved.text
                published = client.post(
                    f"{root}/workflows/{key}/publish", headers=headers
                )
                assert published.status_code == 201, published.text
                latest = graph()
                latest["nodes"][1]["data"] = {
                    "type": "llm",
                    "title": "LLM",
                    "config": {
                        "prompt": "{{start.question}}",
                        "model_id": model_id,
                        "retry_count": 2,
                        "error_branch": True,
                    },
                }
                latest["edges"].append(
                    {
                        "id": "fallback",
                        "source": "value",
                        "sourceHandle": "error",
                        "target": "end",
                    }
                )
                saved = client.put(
                    definition,
                    headers=headers,
                    json={"graph": latest, "expected_revision": 2},
                )
                assert saved.status_code == 200, saved.text
                expected_graph = saved.json()["graph"]
            else:
                published = client.patch(
                    path, headers=headers, json={"published": True}
                )
                assert published.status_code == 200, published.text
            exported = client.get(f"{path}/export", headers=headers)
            assert exported.status_code == 200, exported.text
            data = exported.content
            assert exported.headers["content-type"] == "application/octet-stream"
            assert exported.headers["content-disposition"].endswith('.nf"')
            assert exported.headers["x-content-type-options"] == "nosniff"
            header = b"NEXAFLOW\x02"
            plaintext = unpack_application_file(data)
            assert data == header + sha256(header + plaintext).digest() + plaintext
            another = client.get(f"{path}/export", headers=headers)
            assert another.status_code == 200 and another.content == data
            doc = json.loads(plaintext)
            preview = client.post(
                f"{apps}/import/preview", headers=headers, files=upload(data, "项目.NF")
            )
            assert preview.status_code == 200, preview.text
            assert preview.headers["cache-control"] == "no-store"
            metadata = preview.json()
            if kind == "agent":
                resources = metadata.pop("resources")
                assert len(resources) == 2
                assert {
                    (item["kind"], item["id"], item["version_id"]) for item in resources
                } == {
                    ("knowledge_base", knowledge_id, None),
                    ("tool", tool["tool_id"], tool["version_id"]),
                }
            assert metadata == {
                "name": kind,
                "app_type": kind,
                "model_id": model_id,
                "image_model_id": image_id if kind == "agent" else None,
            }
            if kind == "agent":
                check_invalid_files(client, apps, headers, data)
            assert doc["version"] == 1 and doc["format"] == "nexaflow.application"
            assert set(doc["application"]) == {
                "app_type",
                "name",
                "description",
                "model_id",
                "image_model_id",
                "interaction_config",
                "instructions",
                "knowledge_base_ids",
                "skills",
                "tools",
            }
            assert key.encode() not in plaintext and workspace.encode() not in plaintext
            assert b"api_key" not in plaintext and b"sk-agent" not in plaintext
            assert b"sk-image" not in plaintext
            portable = deepcopy(expected_graph)
            if portable:
                config = portable["nodes"][1]["data"]["config"]
                assert config["retry_count"] == 2 and config["error_branch"]
                assert config.pop("capability_tools") == []
            assert doc["graph"] == portable
            assert exported.headers["cache-control"] == "no-store"

            foreign = client.post(
                f"{target}/agents/import", headers=viewer, files=upload(data)
            )
            assert foreign.status_code == 422, foreign.text
            fields = {"model_id": replacement, "image_model_id": ""}
            files = upload(data)
            if kind == "agent":
                mapped = deepcopy(doc)
                assert mapped["application"]["tools"] == tools
                foreign = client.post(
                    f"{target}/agents/import", headers=viewer, files=files, data=fields
                )
                assert foreign.status_code in {403, 404, 422}, foreign.text
                mapped["application"]["tools"] = []
                foreign = client.post(
                    f"{target}/agents/import",
                    headers=viewer,
                    files=packed(mapped),
                    data=fields,
                )
                assert foreign.status_code in {403, 404, 422}, foreign.text
                mapped["application"]["knowledge_base_ids"] = []
                files = packed(mapped)
            migrated = client.post(
                f"{target}/agents/import", headers=viewer, files=files, data=fields
            )
            assert migrated.status_code == 201, migrated.text
            assert migrated.json()["created_by_user_id"] == member
            assert migrated.json()["model_id"] == replacement
            assert migrated.json()["image_model_id"] is None
            if kind == "workflow":
                migrated_graph = client.get(
                    f"{target}/workflows/{migrated.json()['id']}/definition",
                    headers=viewer,
                ).json()["graph"]
                assert (
                    migrated_graph["nodes"][1]["data"]["config"]["model_id"]
                    == replacement
                )

            assert (
                client.post(
                    f"{apps}/import", headers=headers, files=upload(data)
                ).status_code
                == 409
            )
            doc["application"]["name"] = f"Imported {kind}"
            for invalid in (
                dict(doc, version=2),
                dict(doc, version=True),
                dict(doc, application=dict(doc["application"], published=True)),
                dict(doc, application=dict(doc["application"], model_id="missing")),
                dict(doc, graph=graph() if kind == "agent" else None),
            ):
                failed = client.post(
                    f"{apps}/import", headers=headers, files=packed(invalid)
                )
                assert failed.status_code == 422, failed.text
                assert "User instructions" not in failed.text
            if kind == "workflow":
                invalid = deepcopy(doc)
                invalid["graph"]["edges"][0]["source"] = "missing"
                failed = client.post(
                    f"{apps}/import", headers=headers, files=packed(invalid)
                )
                assert failed.status_code == 422, failed.text
                invalid["graph"] = graph()
                invalid["graph"]["nodes"][1]["data"] = {
                    "type": "llm",
                    "title": "LLM",
                    "config": {"prompt": "draft", "model_id": "missing"},
                }
                failed = client.post(
                    f"{apps}/import", headers=headers, files=packed(invalid)
                )
                assert failed.status_code == 422, failed.text

            imported = client.post(
                f"{apps}/import",
                headers=headers,
                files=upload(data),
                data={"name": f"Imported {kind}"},
            )
            cloned = client.post(f"{path}/clone", headers=headers)
            second = client.post(f"{path}/clone", headers=headers)
            for response in (imported, cloned, second):
                assert response.status_code == 201, response.text
                item = response.json()
                assert item["can_edit"] and not item["published"] and item["id"] != key
                assert item["current_published_version_id"] is None
                assert item["interaction_config"]["prologue"] == "Welcome"
                assert item["instructions"] == "User instructions"
                assert (
                    client.get(f"{apps}/{item['id']}", headers=viewer).status_code
                    == 403
                )
                if kind == "workflow":
                    fresh = client.get(
                        f"{root}/workflows/{item['id']}/definition", headers=headers
                    )
                    assert fresh.json()["revision"] == 1
                    assert fresh.json()["graph"] == expected_graph
                else:
                    assert item["image_model_id"] == image_id
                    assert item["tools"] == tools
                    assert item["knowledge_base_ids"] == [knowledge_id]
            assert imported.json()["name"] == f"Imported {kind}"
            assert cloned.json()["name"] == f"{kind} copy"
            assert second.json()["name"] == f"{kind} copy 2"

            exported_files[kind] = exported.content
    return exported_files


def target_deployment(files: dict[str, bytes]) -> None:
    # A separate in-memory database bootstraps its own signing and credential
    # keys. The only data exchanged by the two instances is the .nf file.
    configured = replace(settings(), jwt_secret_key="", model_secret_key="")
    with (
        patch("tests.support.settings", return_value=configured),
        test_client() as client,
        agent_model_server() as api_base,
    ):
        token, workspace = activate_admin(client)
        headers = auth_headers(token)
        root = f"/api/v1/workspaces/{workspace}"
        apps = f"{root}/agents"
        model_id, image_id = create_models(client, root, headers, api_base)
        knowledge_id, tool = create_resources(client, root, headers, "Production KB")
        assert client.get(apps, headers=headers).json() == []
        for kind, data in files.items():
            renamed = upload(data, f"renamed-{kind}.nf")
            preview = client.post(
                f"{apps}/import/preview", headers=headers, files=renamed
            )
            assert preview.status_code == 200, preview.text
            original = preview.json()
            assert original["app_type"] == original["name"] == kind
            assert original["model_id"] != model_id
            if kind == "agent":
                assert (
                    original["image_model_id"]
                    and original["image_model_id"] != image_id
                )
            # Preview works with an unavailable model. Import cannot silently
            # accept the original deployment's IDs or leave a broken draft.
            missing = client.post(f"{apps}/import", headers=headers, files=renamed)
            assert missing.status_code == 422, missing.text
            fields = {"name": f"Production {kind}", "model_id": model_id}
            if kind == "agent":
                fields["image_model_id"] = image_id
                resources = {item["kind"]: item for item in original["resources"]}
                assert resources["tool"]["label"] == "pdf_skill"
                assert resources["knowledge_base"]["label"] == "Project"
                mappings = []
                for resource, target_id, target_version in (
                    ("tool", tool["tool_id"], tool["version_id"]),
                    ("knowledge_base", knowledge_id, None),
                ):
                    # Models alone are insufficient. A partial mapping must
                    # still check the other resource in the new workspace.
                    missing = client.post(
                        f"{apps}/import", headers=headers, files=renamed, data=fields
                    )
                    assert missing.status_code in {403, 404, 422}, missing.text
                    source = resources[resource]
                    assert source["id"] != target_id
                    if target_version:
                        assert source["version_id"] != target_version
                    mappings.append(
                        {
                            "kind": resource,
                            "source_id": source["id"],
                            "source_version_id": source["version_id"],
                            "target_id": target_id,
                            "target_version_id": target_version,
                        }
                    )
                    fields["resource_mappings"] = json.dumps(mappings)

                tool_mapping, kb_mapping = mappings
                for invalid in (
                    [*mappings, kb_mapping],
                    [tool_mapping, dict(kb_mapping, source_id="unknown")],
                    [dict(tool_mapping, target_version_id=None), kb_mapping],
                ):
                    rejected = client.post(
                        f"{apps}/import",
                        headers=headers,
                        files=renamed,
                        data={**fields, "resource_mappings": json.dumps(invalid)},
                    )
                    assert rejected.status_code == 422, rejected.text
                    assert (
                        rejected.json()["detail"]
                        == "Invalid application resource mapping."
                    )

                # Identical mappings are usable by the destination owner but
                # confer no access to the same workspace's private knowledge.
                _, password = create_workspace_user(client, token, workspace)
                viewer = activate_user(
                    client, "agent-member", password, "TransferMember@123!"
                )
                denied = client.post(
                    f"{apps}/import",
                    headers=auth_headers(viewer),
                    files=renamed,
                    data=fields,
                )
                assert denied.status_code == 403, denied.text
                assert denied.json()["detail"] == "Knowledge base access denied."

            imported = client.post(
                f"{apps}/import", headers=headers, files=renamed, data=fields
            )
            assert imported.status_code == 201, imported.text
            created = imported.json()
            assert created["app_type"] == kind and created["name"] == fields["name"]
            assert created["workspace_id"] == workspace and created["can_edit"]
            assert not created["published"] and created["model_id"] == model_id
            assert created["instructions"] == "User instructions"
            assert created["interaction_config"]["prologue"] == "Welcome"
            if kind == "agent":
                assert created["image_model_id"] == image_id
                assert created["knowledge_base_ids"] == [knowledge_id]
                assert created["tools"] == [tool]
            else:
                saved = client.get(
                    f"{root}/workflows/{created['id']}/definition", headers=headers
                )
                assert saved.status_code == 200, saved.text
                config = saved.json()["graph"]["nodes"][1]["data"]["config"]
                assert config["model_id"] == model_id
                assert config["retry_count"] == 2 and config["error_branch"]
        assert len(client.get(apps, headers=headers).json()) == 2


def run() -> None:
    keyring.reset_secret_keys()
    try:
        files = source_deployment()
        keyring.reset_secret_keys()
        # File handling has no deployment key prerequisite, even before boot.
        for data in files.values():
            assert pack_application_file(unpack_application_file(data)) == data
        target_deployment(files)
    finally:
        keyring.reset_secret_keys()


if __name__ == "__main__":
    run()
