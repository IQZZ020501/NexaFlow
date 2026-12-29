"""Frame access, identity isolation, uploads and real eager Agent/Workflow runs."""

import asyncio
from base64 import b64decode
from datetime import timedelta
from io import BytesIO
from unittest.mock import patch

from PIL import Image
from tests.agents.agents import (
    agent_model_server,
    assert_upload_cleanup_queued,
    model_payload,
)
from tests.support import (
    activate_admin,
    auth_headers,
    create_active_user,
    test_client,
)
from tests.workflows.workflows import graph

from app.entities.defaults import utc_now
from app.infra.security.agent_rate_limit import (
    AuthRateLimitExceeded,
    AuthRateLimitUnavailable,
)

SITE = "https://help.example"
OTHER = "https://portal.example"
POLICY = {
    "enabled": True,
    "access_mode": "anonymous",
    "allowed_origins": [SITE, OTHER],
    "show_history": True,
    "allow_uploads": True,
}
FILES = {"files": ("notes.txt", b"private visitor attachment", "text/plain")}


def configure(client, management, admin, **overrides):
    payload = {**POLICY, **overrides}
    response = client.put(f"{management}/embed-settings", headers=admin, json=payload)
    assert response.status_code == 200 and response.json() == payload, response.text


def session(client, base, *, site=SITE, previous=None, headers=None):
    response = client.post(
        f"{base}/session",
        headers=headers,
        json={"origin": site, "previous_token": previous},
    )
    assert response.status_code == 200, response.status_code
    assert "no-store" in response.headers["cache-control"]
    assert response.json()["profile"]["id"] == base.rsplit("/", 1)[-1]
    assert response.json()["profile"]["name"] == response.json()["app_type"]
    assert "model_name" not in response.json()["profile"]
    assert "workspace_id" not in response.json()["profile"]
    return response.json()["token"]


def publish(client, workspace, admin, model_id, kind):
    response = client.post(
        f"{workspace}/agents",
        headers=admin,
        json={
            "name": kind,
            "app_type": kind,
            "model_id": model_id,
            "interaction_config": {
                "prologue": "Ask a question",
                "file_upload": True,
                "file_upload_setting": {"file_upload_type": ["document"]},
            },
        },
    )
    assert response.status_code == 201, response.text
    app_id = response.json()["id"]
    management = f"{workspace}/agents/{app_id}"
    base = f"/api/v1/embed/{app_id}"
    assert client.get(f"{base}/policy", params={"origin": SITE}).status_code == 404
    configure(client, management, admin)
    assert client.post(f"{base}/session", json={"origin": SITE}).status_code == 404
    if kind == "workflow":
        workflow = f"{workspace}/workflows/{app_id}"
        definition = graph()
        definition["nodes"][1]["data"] = {
            "type": "form-node",
            "title": "Form",
            "config": {
                "form_field_list": [
                    {
                        "variable": "name",
                        "name": "Name",
                        "type": "input",
                        "is_required": True,
                    }
                ],
                "form_content_format": "Fill {{ form }}",
            },
        }
        saved = client.put(
            f"{workflow}/definition",
            headers=admin,
            json={"expected_revision": 1, "graph": definition},
        )
        assert saved.status_code == 200, saved.text
        published = client.post(f"{workflow}/publish", headers=admin)
        assert published.status_code == 201, published.text
    else:
        published = client.patch(management, headers=admin, json={"published": True})
        assert published.status_code == 200, published.text
    response = client.get(f"{base}/policy", params={"origin": SITE})
    assert response.json() == {**POLICY, "allowed_origins": [SITE]}, response.text
    for origin in (f"{SITE}.invalid", f"{SITE}:8443", "null"):
        assert (
            client.get(f"{base}/policy", params={"origin": origin}).status_code == 404
        )
        assert (
            client.post(f"{base}/session", json={"origin": origin}).status_code == 404
        )
    return base, management


def guest_runs(client, base, kind, admin):
    token = session(client, base)
    visitor = auth_headers(token)
    stranger = auth_headers(session(client, base))
    runs = f"{base}/runs"
    assert client.get(runs).status_code == 401
    assert client.get(runs, headers=admin).status_code == 401
    assert client.get("/api/v1/auth/me", headers=visitor).status_code == 401
    if kind == "agent":
        unsupported = client.post(
            f"{base}/uploads",
            headers=visitor,
            files={"files": ("archive.zip", b"unsupported", "application/zip")},
        )
        assert unsupported.status_code == 422, unsupported.text
    upload = client.post(f"{base}/uploads", headers=visitor, files=FILES)
    assert upload.status_code == 201, upload.text
    file_id = upload.json()["items"][0]["id"]
    body = {"question": "What is this?", "file_ids": [file_id]}
    assert client.post(runs, headers=stranger, json=body).status_code == 404
    # A member logged in as the publisher still cannot consume a frame upload.
    app_id = base.rsplit("/", 1)[-1]
    public = f"/api/v1/public/{kind}s/{app_id}"
    public_body = (
        {"goal": "Question", "file_ids": [file_id]} if kind == "agent" else body
    )
    assert (
        client.post(f"{public}/runs", headers=admin, json=public_body).status_code
        == 404
    )
    response = client.post(runs, headers=visitor, json=body)
    assert response.status_code == 201, response.text
    run = response.json()
    item = f"{runs}/{run['id']}"
    assert client.get(item, headers=stranger).status_code == 404
    assert client.post(f"{item}/cancel", headers=stranger).status_code == 404
    assert client.get(runs, headers=stranger).json() == {"items": []}
    detail = client.get(item, headers=visitor)
    assert detail.status_code == 200 and detail.json()["progress"] == [], detail.text
    form = {"runtime_node_id": "value", "form_data": {"name": "Sam"}}
    if kind == "agent":
        assert detail.json()["status"] == "succeeded", detail.text
        assert detail.json()["result"] == "Completed."
        assert detail.json()["attachments"][0]["filename"] == "notes.txt"
        assert (
            client.post(f"{item}/form", headers=visitor, json=form).status_code == 404
        )
    else:
        assert detail.json()["status"] == "awaiting_input", detail.text
        assert detail.json()["pending_form"]["runtime_node_id"] == "value"
        assert run.get("pending_form") == detail.json()["pending_form"], run
        assert detail.json()["inputs"] == {
            "question": body["question"],
            "files": [
                {
                    "name": "notes.txt",
                    "size_bytes": len(FILES["files"][1]),
                    "category": "document",
                }
            ],
        }
        assert (
            client.post(f"{item}/form", headers=stranger, json=form).status_code == 404
        )
        result = client.post(f"{item}/form", headers=visitor, json=form)
        assert result.status_code == 200 and result.json()["status"] == "succeeded", (
            result.text
        )
        assert result.json()["outputs"] == {"result": "done"}
        assert result.json()["progress"] == [] and result.json()["tool_calls"] == []
    assert client.post(runs, headers=visitor, json=body).status_code == 404
    resumed = auth_headers(session(client, base, previous=token))
    history = client.get(
        runs, headers=resumed, params={"conversation_id": run["conversation_id"]}
    )
    assert [row["id"] for row in history.json()["items"]] == [run["id"]], history.text
    assert history.json()["items"][0]["progress"] == []
    other_site = auth_headers(session(client, base, site=OTHER, previous=token))
    assert client.get(item, headers=other_site).status_code == 404

    # Leave an Agent queued for cancellation. The workflow pauses at its form.
    if kind == "agent":
        with patch("app.ports.runs.enqueue_agent_run", return_value=True):
            pending = client.post(runs, headers=visitor, json={"question": "Stop"})
    else:
        pending = client.post(runs, headers=visitor, json={"question": "Stop"})
    assert pending.status_code == 201, pending.text
    cancel = client.post(f"{runs}/{pending.json()['id']}/cancel", headers=visitor)
    assert cancel.status_code == 200 and cancel.json()["status"] == "cancelled", (
        cancel.text
    )
    return token


def check_limits(client, base, guest):
    with (
        patch(
            "app.application.embeds.sessions.enforce_auth_ip_rate_limit",
            side_effect=AuthRateLimitExceeded(17),
        ) as limit,
        patch("app.application.embeds.sessions.embed_context") as context,
    ):
        response = client.get(f"{base}/launcher", headers={"Origin": SITE})
        assert response.status_code == 429 and response.headers["retry-after"] == "17"
        assert limit.await_args.args[1:] == (
            f"embed:{base.rsplit('/', 1)[1]}:launcher", "testclient", 60
        )
        context.assert_not_awaited()
    with patch(
        "app.application.embeds.sessions.enforce_auth_ip_rate_limit",
        side_effect=AuthRateLimitExceeded(17),
    ):
        for response in (
            client.post(f"{base}/session", json={"origin": SITE}),
            client.post(f"{base}/runs", headers=guest, json={"question": "Stop"}),
            client.post(f"{base}/uploads", headers=guest, files=FILES),
        ):
            assert response.status_code == 429
            assert response.headers["retry-after"] == "17"
    with patch(
        "app.application.embeds.sessions.enforce_auth_ip_rate_limit",
        side_effect=AuthRateLimitUnavailable(),
    ):
        assert client.post(f"{base}/session", json={"origin": SITE}).status_code == 503
        assert client.get(f"{base}/launcher", headers={"Origin": SITE}).status_code == 503
    with patch(
        "app.application.embeds.sessions.utc_now",
        return_value=utc_now() - timedelta(days=2),
    ):
        expired = session(client, base)
    assert client.get(f"{base}/runs", headers=auth_headers(expired)).status_code == 401


def check_appearance(client, base, management, admin, workflow):
    avatar = f"{management}/avatar"
    collection, agent_id = management.rsplit("/", 1)
    workspace_id = collection.split("/")[-2]
    public = f"/api/v1/public/agents/{agent_id}/profile"
    launcher = f"{base}/launcher"
    original = client.get(management, headers=admin).json()["interaction_config"]
    assert "appearance" not in original

    def object_key(uploaded):
        return f"agent-avatars/{workspace_id}/{agent_id}/{uploaded['avatar_key']}.webp"

    def save(appearance, **changes):
        return client.patch(
            management,
            headers=admin,
            json={
                "interaction_config": {**original, "appearance": appearance},
                **changes,
            },
        )

    def upload(color):
        stream = BytesIO()
        Image.new("RGB", (230, 100), color).save(stream, "PNG")
        response = client.post(
            avatar, headers=admin, files={"file": ("avatar.png", stream.getvalue())}
        )
        assert response.status_code == 201, response.text
        result = response.json()
        with Image.open(
            BytesIO(b64decode(result["avatar_data"].split(",")[1]))
        ) as thumbnail:
            assert thumbnail.size == (160, 160) and thumbnail.format == "WEBP"
        return result

    assert save({}).json()["has_unpublished_changes"] is False
    for invalid in (
        {"primary_color": "red"},
        {"avatar_key": "../avatar"},
        {"welcome_message": "x" * 201},
    ):
        assert save(invalid).status_code == 422
    assert (
        client.post(
            avatar, headers=admin, files={"file": ("a.jpg", b"<svg/>")}
        ).status_code
        == 422
    )
    assert (
        client.post(
            avatar, headers=admin, files={"file": ("a.png", b"x" * 2097153)}
        ).status_code
        == 413
    )
    a = upload("red")
    style = {
        "avatar_key": a["avatar_key"],
        "primary_color": "#aabbcc",
        "welcome_message": "Ask me anything",
        "hide_branding": True,
    }
    assert (
        client.patch(
            workflow, headers=admin, json={"interaction_config": {"appearance": style}}
        ).status_code
        == 422
    )
    empty = client.patch(
        workflow, headers=admin, json={"interaction_config": {"appearance": {}}}
    )
    assert empty.status_code == 200, empty.text
    assert "appearance" not in empty.json()["interaction_config"]
    assert save(style).json()["has_unpublished_changes"]
    assert client.get(avatar, headers=admin).json() == a
    assert (
        "appearance"
        not in client.get(public, headers=admin).json()["interaction_config"]
    )
    assert save(style, published=True).json()["has_unpublished_changes"] is False
    clone = client.post(f"{management}/clone", headers=admin)
    assert clone.status_code == 201, clone.text
    assert clone.json()["interaction_config"]["appearance"] == {
        key: value for key, value in style.items() if key != "avatar_key"
    }
    b = upload("green")
    updated = {**style, "avatar_key": b["avatar_key"], "welcome_message": "Second"}
    foreign = client.patch(
        f"{collection}/{clone.json()['id']}",
        headers=admin,
        json={"interaction_config": {"appearance": updated}},
    )
    assert foreign.status_code == 422
    assert save(updated).json()["has_unpublished_changes"]
    assert client.get(avatar, headers=admin).json() == b
    assert (
        client.get(launcher, headers={"Origin": "https://unlisted.example"}).status_code
        == 404
    )
    authorized = client.get(launcher, headers={"Origin": SITE})
    assert authorized.headers["Access-Control-Allow-Origin"] == SITE
    assert authorized.json() == {
        "primary_color": "#aabbcc",
        "avatar_data": a["avatar_data"],
    }
    for profile in (
        client.get(public, headers=admin).json(),
        client.post(f"{base}/session", json={"origin": SITE}).json()["profile"],
    ):
        assert profile["interaction_config"]["appearance"] == style
        assert profile["avatar_data"] == a["avatar_data"]
    assert save(updated, published=True).json()["has_unpublished_changes"] is False
    assert client.get(public, headers=admin).json()["avatar_data"] == b["avatar_data"]
    assert (
        client.post(f"{base}/session", json={"origin": SITE}).json()["profile"][
            "interaction_config"
        ]["appearance"]
        == updated
    )
    # Old IDs are neither reusable temporary uploads nor portable references.
    assert save(style).status_code == 422
    draft = upload("blue")
    assert save({"avatar_key": draft["avatar_key"]}).status_code == 200
    assert save(None).status_code == 200
    asyncio.run(assert_upload_cleanup_queued(object_key(draft)))
    assert client.get(avatar, headers=admin).status_code == 404
    assert client.get(public, headers=admin).json()["avatar_data"] == b["avatar_data"]
    return object_key(a), object_key(b)


def check_login(client, base, management, admin_token, guest):
    admin = auth_headers(admin_token)
    runs = f"{base}/runs"
    configure(client, management, admin, access_mode="login")
    assert (
        client.get(f"{base}/launcher", headers={"Origin": SITE}).json()["avatar_data"]
        is None
    )
    assert client.get(runs, headers=guest).status_code == 401
    assert client.post(f"{base}/session", json={"origin": SITE}).status_code == 401
    member_id, token = create_active_user(client, admin_token, "outsider")
    outsider = client.post(
        f"{base}/session", headers=auth_headers(token), json={"origin": SITE}
    )
    assert outsider.status_code == 404
    membership = client.post(
        f"{management.split('/agents/')[0]}/members",
        headers=admin,
        json={"user_id": member_id, "role": "member"},
    )
    assert membership.status_code == 201, membership.text
    member = auth_headers(token)
    assert (
        client.post(
            f"{management}/avatar", headers=member, files={"file": ("a.png", b"test")}
        ).status_code
        == 403
    )
    authorized = auth_headers(session(client, base, headers=member))
    assert client.get(runs, headers=authorized).json() == {"items": []}
    created = client.post(
        runs, headers=authorized, json={"question": "Member question"}
    )
    assert created.status_code == 201, created.text
    item = f"{runs}/{created.json()['id']}"
    reopened = auth_headers(session(client, base, headers=member))
    assert client.get(item, headers=reopened).status_code == 200
    publisher = auth_headers(session(client, base, headers=admin))
    assert client.get(item, headers=publisher).status_code == 404
    other = auth_headers(session(client, base, site=OTHER, headers=member))
    assert client.get(item, headers=other).status_code == 404
    assert client.post("/api/v1/auth/logout").status_code == 204
    assert client.get(item, headers=authorized).status_code == 401


def run():
    with test_client() as client, agent_model_server() as model_base:
        token, workspace_id = activate_admin(client)
        admin = auth_headers(token)
        workspace = f"/api/v1/workspaces/{workspace_id}"
        model = client.post(
            f"{workspace}/models", headers=admin, json=model_payload(model_base)
        )
        assert model.status_code == 201, model.text
        model_id = model.json()["id"]
        agent, management = publish(client, workspace, admin, model_id, "agent")
        workflow, wf_management = publish(
            client, workspace, admin, model_id, "workflow"
        )
        visitor = auth_headers(guest_runs(client, agent, "agent", admin))
        guest = auth_headers(guest_runs(client, workflow, "workflow", admin))
        assert client.get(f"{workflow}/runs", headers=visitor).status_code == 401
        check_limits(client, agent, visitor)

        configure(client, wf_management, admin, show_history=False, allow_uploads=False)
        assert client.get(f"{workflow}/runs", headers=guest).status_code == 401
        restricted = auth_headers(session(client, workflow))
        assert client.get(f"{workflow}/runs", headers=restricted).status_code == 403
        assert (
            client.post(
                f"{workflow}/uploads", headers=restricted, files=FILES
            ).status_code
            == 403
        )
        rejected = client.post(
            f"{workflow}/runs",
            headers=restricted,
            json={"question": "Test", "file_ids": ["no"]},
        )
        assert rejected.status_code == 403
        configure(client, wf_management, admin, enabled=False)
        assert client.get(f"{workflow}/runs", headers=restricted).status_code == 404
        assert (
            client.post(f"{workflow}/session", json={"origin": SITE}).status_code == 404
        )

        historical = check_appearance(client, agent, management, admin, wf_management)
        check_login(client, agent, management, token, visitor)
        active = auth_headers(session(client, agent, headers=admin))
        unpublished = client.patch(management, headers=admin, json={"published": False})
        assert unpublished.status_code == 200, unpublished.text
        assert client.get(f"{agent}/runs", headers=active).status_code == 404
        assert client.get(f"{agent}/policy", params={"origin": SITE}).status_code == 404
        assert (
            client.get(f"{agent}/launcher", headers={"Origin": SITE}).status_code == 404
        )
        deleted = client.delete(management, headers=admin)
        assert deleted.status_code == 204, deleted.text
        for key in historical:
            asyncio.run(assert_upload_cleanup_queued(key))


if __name__ == "__main__":
    run()
    print("OK: embed runtime")
