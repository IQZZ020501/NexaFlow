"""Agent settings through draft saves, releases, Runs and portable copies."""

import asyncio
import json

from tests.agents.agents import agents_url

from app.application.agents.runs.instructions import resolve_instructions
from app.domain.agents.access.publications import (
    agent_publication_hash,
    build_agent_configuration_snapshot,
    build_agent_resource_snapshot,
)
from app.domain.agents.service import (
    _agent_has_unpublished_changes,
    agent_publication_from_version,
)
from app.entities.agents import Agent, AgentPublicationVersion
from app.entities.defaults import new_id
from app.infra.db.repositories.agents import repository
from app.infra.db.session import get_session_factory
from app.infra.security.application_file import (
    pack_application_file,
    unpack_application_file,
)

_RETIRED_SPEECH = {"stt_type": "REALTIME", "stt_model_id": "old-speech-model"}


async def _check_run(identity, period, username):
    async with get_session_factory()() as db:
        run = await repository.get_agent_run_by_id(db, identity)
    assert run is not None
    assert f"Caller {username} at Test Workspace" in run.instructions
    assert "Period: " + period in run.instructions  # Substitution is single-pass.
    assert "Additional behavior constraints: Avoid estimates" in run.instructions
    assert "+08:00" in run.instructions and "{{current_time}}" not in run.instructions
    assert "reference_uploads" not in str(run.application_snapshot)
    assert (
        "reference_files"
        not in run.application_snapshot["configuration"]["interaction_config"]
    )


def _legacy_publication():
    old = {
        "output_format": "json",
        "output_style": "Brief",
        "reference_files": [
            {"id": "a" * 64, "kind": "template", "name": "old.xlsx", "size_bytes": 12}
        ],
    }
    agent = Agent(published=True, interaction_config=old)
    config = build_agent_configuration_snapshot(agent)
    assert not old.keys() & config["interaction_config"].keys()
    config["interaction_config"].update(old, **_RETIRED_SPEECH)
    resources = build_agent_resource_snapshot([], [])
    version = AgentPublicationVersion(
        agent_id=agent.id,
        configuration_snapshot=config,
        resource_snapshot=resources,
        configuration_hash=agent_publication_hash(config, resources),
    )
    assert not _agent_has_unpublished_changes(agent, [], version, [])
    agent.interaction_config = {
        **old,
        "stt_type": "RECORDING",
        "stt_model_id": "new-speech-model",
    }
    assert _agent_has_unpublished_changes(agent, [], version, [])
    agent.interaction_config = old
    agent.instructions = "New request"
    assert _agent_has_unpublished_changes(agent, [], version, [])
    publication = agent_publication_from_version(version)
    assert not old.keys() & publication.interaction_config.keys()
    assert not _RETIRED_SPEECH.keys() & publication.interaction_config.keys()
    assert asyncio.run(resolve_instructions(None, "Task", old, "", None)) == "Task"
    assert agent_publication_hash(config, resources) == version.configuration_hash


def assert_agent_configuration(client, workspace, owner, member, model_id):
    _legacy_publication()
    apps = agents_url(workspace)
    old, new = "Q1 {{username}}", "Q2 {{username}}"
    job = {"title": "Report", "prompt": "Prepare the quarterly report"}
    config = {
        "prologue": "Welcome",
        "quick_tasks": [job],
        "stt_type": "BROWSER",
        "variables": [{"name": "period", "value": old}],
        "behavior_rules": "Avoid estimates",
        "temperature": 0.3,
    }
    payload = {
        "name": "Report writer",
        "model_id": model_id,
        "instructions": "Caller {{ username }} at {{workspace}} on {{current_time}}. Period: {{period}}",
        "interaction_config": config,
    }
    for rejected in (
        {"interaction_config": _RETIRED_SPEECH},
        {"interaction_config": {"stt_type": "RECORDING"}},
        {
            "interaction_config": {
                "variables": [{"name": "username", "value": "invalid"}]
            }
        },
        {"interaction_config": {"quick_tasks": [job] * 5}},
    ):
        response = client.post(apps, headers=owner, json={**payload, **rejected})
        assert response.status_code == 422, response.text
    response = client.post(apps, headers=owner, json=payload)
    assert response.status_code == 201, response.text
    agent = response.json()
    url = f"{apps}/{agent['id']}"
    public = f"/api/v1/public/agents/{agent['id']}"
    saved = client.get(url, headers=owner).json()["interaction_config"]
    assert saved == agent["interaction_config"]
    assert "reference_files" not in saved
    assert client.get(f"{url}/export", headers=member).status_code == 403

    def start(endpoint, user):
        response = client.post(
            f"{endpoint}/runs",
            headers=user,
            json={"goal": "Report", "conversation_id": new_id()},
        )
        assert response.status_code == 201, response.text
        return response.json()["id"]

    publish = {"published": True, "publication_scope": "workspace"}
    client.patch(url, headers=owner, json=publish).raise_for_status()
    profile = client.get(f"{public}/profile", headers=member).json()[
        "interaction_config"
    ]
    assert profile["quick_tasks"] == [job] and profile["prologue"] == "Welcome"
    assert profile.get("stt_type", "NONE") == profile["tts_type"] == "NONE"
    assert (
        not {
            "reference_files",
            "variables",
            "behavior_rules",
            "temperature",
        }
        & profile.keys()
    )
    replacement = {
        "interaction_config": {
            **config,
            "variables": [{"name": "period", "value": new}],
        },
    }
    changed = client.patch(url, headers=owner, json=replacement)
    changed.raise_for_status()
    assert changed.json()["has_unpublished_changes"]
    frozen = start(public, member)
    asyncio.run(_check_run(start(url, owner), new, "admin"))
    client.patch(url, headers=owner, json=publish).raise_for_status()
    asyncio.run(_check_run(frozen, old, "interactive-other"))
    asyncio.run(_check_run(start(public, member), new, "interactive-other"))

    exported = client.get(f"{url}/export", headers=owner)
    exported.raise_for_status()
    document = json.loads(unpack_application_file(exported.content))
    assert "reference_uploads" not in document["application"]
    assert "reference_files" not in document["application"]["interaction_config"]
    # Ignore retired bindings and files without losing the rest of the draft.
    document["application"]["interaction_config"].update(_RETIRED_SPEECH)
    document["application"]["reference_uploads"] = [
        {"name": "old.md", "kind": "reference", "data": "b2xk"}
    ]
    legacy = pack_application_file(json.dumps(document).encode())
    for response in (
        client.post(f"{url}/clone", headers=owner),
        client.post(
            f"{apps}/import",
            headers=owner,
            files={"file": ("report.nf", legacy, "application/octet-stream")},
            data={"name": "Imported report"},
        ),
    ):
        assert response.status_code == 201, response.text
        draft = response.json()
        assert "reference_files" not in draft["interaction_config"]
        assert not _RETIRED_SPEECH.keys() & draft["interaction_config"].keys()
        assert not draft["published"] and draft["id"] != agent["id"]
        asyncio.run(_check_run(start(f"{apps}/{draft['id']}", owner), new, "admin"))
