"""Run the Agent knowledge tool against a migrated, isolated pg_search database."""

import os
from dataclasses import replace

from fastapi.testclient import TestClient
from tests.knowledge.knowledge import knowledge_url, upload_document
from tests.models.llm import model_payload, model_test_server, models_url
from tests.support import activate_admin, auth_headers, settings

from app.application.agents.tools.builder import build_knowledge_search_tool
from app.infra.db.repositories.identity.users import get_active_user_by_username
from app.infra.db.repositories.knowledge.repository import get_knowledge_base_by_id
from app.infra.db.session import get_session_factory
from app.main import create_app


def main() -> None:
    database = os.environ.get("NEXAFLOW_TEST_DATABASE_URL", "")
    if not database.startswith("postgresql+psycopg://"):
        raise RuntimeError(
            "Set NEXAFLOW_TEST_DATABASE_URL to a migrated, isolated PostgreSQL database."
        )
    config = replace(settings(), database_url=database)
    with TestClient(create_app(config)) as client, model_test_server() as provider:
        token, workspace = activate_admin(client)
        headers = auth_headers(token)
        model = client.post(
            models_url(workspace),
            headers=headers,
            json={
                **model_payload(provider),
                "name": "kb-embedding",
                "provider": "model_openai_provider",
                "provider_type": "openai_compatible",
                "model_type": "EMBEDDING",
                "model_name": "text-embedding-3-small",
            },
        )
        model.raise_for_status()
        base = client.post(
            knowledge_url(workspace),
            headers=headers,
            json={"name": "Guide", "embedding_model_id": model.json()["id"]},
        )
        base.raise_for_status()
        base_id = base.json()["id"]
        doc = upload_document(
            client,
            token,
            workspace,
            base_id,
            "guide.txt",
            "知识库检索指南".encode(),
            "text/plain",
        )
        path = knowledge_url(workspace, f"/{base_id}/documents/{doc['id']}")
        client.post(path + "/parse", headers=headers).raise_for_status()
        chunk = client.get(path + "/chunks", headers=headers).json()[0]
        assert chunk["status"] == "indexed"

        async def make_tool():
            async with get_session_factory()() as db:
                actor = await get_active_user_by_username(db, "admin")
                knowledge_base = await get_knowledge_base_by_id(db, base_id)
            assert actor and knowledge_base
            return build_knowledge_search_tool(
                [knowledge_base], workspace, actor, None, config
            )

        assert client.portal is not None
        tool = client.portal.call(make_tool)
        query = {"query": "知识库"}
        for mode, sources in (
            ({}, ["vector", "keywords"]),
            ({"search_mode": "keywords"}, ["keywords"]),
            ({"search_mode": "embedding"}, ["vector"]),
        ):
            result = client.portal.call(tool.ainvoke, {**query, **mode})
            assert not result.is_error and result.output["evidence_status"] == "found"
            (hit,) = result.output["hits"]
            assert hit["chunk_id"] == chunk["id"] and hit["source_ref"]
            assert hit["sources"] == sources

        revision = client.get(path, headers=headers).json()["updated_at"]
        client.patch(
            path + "/chunks",
            headers=headers,
            json={"updated_at": revision, "chunk_id": chunk["id"], "action": "disable"},
        ).raise_for_status()
        result = client.portal.call(tool.ainvoke, query)
        assert not result.is_error and result.output["evidence_status"] == "not_found"
        assert result.output["retrieval_stats"][0]["candidates"] == 0


if __name__ == "__main__":
    main()
