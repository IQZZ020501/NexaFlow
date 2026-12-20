"""Exercise folder scoping, version rollback and reversible deletion via HTTP."""

import asyncio
from unittest.mock import patch

import httpx2
from tests.knowledge.knowledge import knowledge_url
from tests.models.llm import model_payload, model_test_server, models_url
from tests.support import activate_admin, auth_headers, create_active_user, test_client


async def simulate_legacy_document(document_id):
    from app.domain.knowledge.models import KnowledgeDocument
    from app.infra.db.session import get_session_factory

    async with get_session_factory()() as db:
        row = await db.get(KnowledgeDocument, document_id)
        row.meta = {k: v for k, v in row.meta.items() if k != "indexed_model_id"}
        await db.commit()


def main():
    with test_client() as client, model_test_server() as provider:
        token, workspace = activate_admin(client)
        headers = auth_headers(token)
        root = knowledge_url(workspace)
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
        ).json()
        base = client.post(
            root,
            headers=headers,
            json={
                "name": "files",
                "embedding_model_id": model["id"],
            },
        ).json()
        url = f"{root}/{base['id']}"

        def change(action, ids=(), folder="", expected=204):
            response = client.post(
                url + "/organize",
                headers=headers,
                json={
                    "action": action,
                    "document_ids": ids,
                    "folder": folder,
                },
            )
            assert response.status_code == expected, response.text

        def add(text, previous=None):
            attachment = client.post(
                url + "/attachments",
                headers=headers,
                files={"file": ("doc.md", text, "text/markdown")},
            )
            key = attachment.json()["id"]
            response = client.post(
                url + "/documents",
                headers=headers,
                json={
                    "attachment_ids": [key],
                    "staged": False,
                    "quick_import": True,
                    "folders": {key: "A/B"},
                    "replacements": {key: previous} if previous else {},
                },
            )
            assert response.status_code == 201, response.text
            return response.json()[0]["id"]

        def page(**params):
            response = client.get(
                url + "/documents/page", params=params, headers=headers
            )
            assert response.status_code == 200, response.text
            return response.json()

        query = {"query": "No match yet", "search_mode": "embedding"}
        assert (
            client.post(url + "/query/inspect", headers=headers, json=query).status_code
            == 200
        )
        assert client.get(url + "/usage", headers=headers).json()["queries"] == 0
        assert client.post(url + "/query", headers=headers, json=query).json() == []
        stats = client.get(url + "/usage", headers=headers).json()
        assert stats["queries"] == 1 and stats["hits"] == 0
        assert stats["misses"] == [{"question": "No match yet", "count": 1}]
        change("create_folder", folder="../bad", expected=422)
        change("create_folder", folder="C")
        first = add(b"Old information")
        assert page(folder="C")["total"] == 0
        assert page(folder="A/B")["folders"] == ["A", "A/B", "C"]
        assert page()["items"][0]["meta"]["content_hash"]
        path = f"{url}/documents/{first}"

        def change_chunk(action, **args):
            chunk = client.get(path + "/chunks", headers=headers).json()[0]
            revision = client.get(path, headers=headers).json()["updated_at"]
            response = client.patch(
                path + "/chunks",
                headers=headers,
                json={
                    "updated_at": revision,
                    "chunk_id": chunk["id"],
                    "action": action,
                    **args,
                },
            )
            assert response.status_code == 204, response.text
            return client.get(path + "/chunks", headers=headers).json()

        assert change_chunk("disable")[0]["disabled"]
        assert all(item["disabled"] for item in change_chunk("split", content="Hidden", second="Still hidden"))
        assert len(change_chunk("delete")) == 1
        assert not change_chunk("enable")[0]["disabled"]
        chunks = change_chunk("split", content="First", second="Second")
        assert len(chunks) == 2 and all(item["status"] == "indexed" for item in chunks)
        assert change_chunk("disable")[0]["disabled"]
        assert not change_chunk("enable")[0]["disabled"]
        assert (
            len(change_chunk("merge", content="Together", next_id=chunks[1]["id"])) == 1
        )
        assert len(change_chunk("add", content="Extra")) == 2
        assert len(change_chunk("delete")) == 1
        assert change_chunk("update", content="Corrected")[0]["content"] == "Corrected"
        second = add(b"Updated information", first)
        assert page(version_group=first)["total"] == 2
        assert page(status="ready")["items"][0]["id"] == second
        change("rollback", [first])
        assert page(status="ready")["items"][0]["id"] == first
        change("move", [first], "C")
        change("remove_folder", folder="C", expected=409)
        change("trash", [first])
        assert page(folder="C")["total"] == 0
        assert page(trash=True)["items"][0]["id"] == first
        path = f"{url}/documents/{first}"
        assert client.get(path, headers=headers).status_code == 404
        assert client.post(path + "/index", headers=headers).status_code == 404
        change("restore", [first])
        assert page(folder="C", status="ready")["total"] == 1
        assert (
            client.delete(path + "?trash_only=true", headers=headers).status_code == 409
        )
        change("trash", [first])
        assert (
            client.delete(path + "?trash_only=true", headers=headers).status_code == 204
        )
        assert page(trash=True)["total"] == 0
        change("remove_folder", folder="C")

        def sync(source, expected=200):
            response = client.post(
                url + "/sync-web", headers=headers, json={"url": source}
            )
            assert response.status_code == expected, response.text
            return response.json()

        for bad in (
            "http://example.com",
            "https://127.0.0.1",
            "https://user@example.org",
            "https://example.org/?secret",
        ):
            sync(bad, 422)

        class Page(httpx2.AsyncByteStream):
            async def __aiter__(self):
                yield f"<body><h1>{title}</h1><script>ignored</script></body>".encode()

        async def read(request):
            assert request.method == "GET"
            return httpx2.Response(
                200, headers={"content-type": "text/html"}, stream=Page()
            )

        title = "First public page"
        source = "https://example.org/docs"
        with patch("app.adapters.knowledge_web.public_http_transport") as transport:
            transport.return_value.__aenter__.return_value.handle_async_request = read
            initial = sync(source)
            assert initial["changed"]
            assert not sync(source)["changed"]
            title = "Updated public page"
            latest = sync(source)
            assert latest["changed"] and latest["document_id"] != initial["document_id"]
            assert page(version_group=initial["document_id"])["total"] == 2
            assert page(status="ready")["items"][0]["meta"]["source_url"] == source
            query["query"] = title
            hits = client.post(url + "/query", headers=headers, json=query).json()
            assert hits[0]["document_id"] == latest["document_id"], hits
            assert "ignored" not in hits[0]["content"]
            stats = client.get(url + "/usage", headers=headers).json()
            assert (
                stats["queries"] == 2
                and stats["hits"] == 1
                and stats["indexed_tokens"] > 0
            )
            assert stats["documents"][0]["id"] == latest["document_id"]
        asyncio.run(simulate_legacy_document(latest["document_id"]))
        updated = client.patch(url, headers=headers, json={"embedding_model_id": None})
        assert updated.status_code == 200, updated.text
        changed = page(status="stale")
        assert changed["total"] == 3, changed
        assert changed["summary"]["ready"] == 0
        assert all(doc["meta"]["indexed_model_id"] == model["id"] for doc in changed["items"])
        assert client.patch(url, headers=headers, json={"embedding_model_id": model["id"]}).status_code == 200
        assert page(status="ready")["total"] == 1
        _, outsider = create_active_user(client, token, "unrelated")
        assert client.get(
            url + "/usage", headers=auth_headers(outsider)
        ).status_code in {403, 404}
        assert client.post(
            url + "/sync-web", headers=auth_headers(outsider), json={"url": source}
        ).status_code in {403, 404}
        assert client.post(
            url + "/organize",
            headers=auth_headers(outsider),
            json={
                "action": "trash",
                "document_ids": [second],
            },
        ).status_code in {403, 404}


if __name__ == "__main__":
    main()
