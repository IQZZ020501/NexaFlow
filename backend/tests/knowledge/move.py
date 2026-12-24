"""Document migration against isolated SQL, object storage and Qdrant."""

from unittest.mock import patch

from tests.knowledge.knowledge import knowledge_url, upload_document
from tests.models.llm import model_payload, model_test_server, models_url
from tests.support import (
    activate_admin,
    auth_headers,
    create_active_user,
    settings,
    test_client,
)

from app.adapters.rag import vector_store
from app.domain.knowledge.documents.parsing import DocumentAssetDraft, asset_marker


def main():
    with test_client() as client, model_test_server() as provider:
        token, workspace = activate_admin(client)
        headers = auth_headers(token)
        root = knowledge_url(workspace)
        store = vector_store._client(settings())

        def model(name):
            response = client.post(
                models_url(workspace),
                headers=headers,
                json={
                    **model_payload(provider),
                    "name": name,
                    "provider": "model_openai_provider",
                    "provider_type": "openai_compatible",
                    "model_type": "EMBEDDING",
                    "model_name": name,
                },
            )
            assert response.status_code == 201, response.text
            return response.json()["id"]

        def base(name, model_id):
            response = client.post(
                root,
                headers=headers,
                json={"name": name, "embedding_model_id": model_id},
            )
            assert response.status_code == 201, response.text
            return response.json()["id"]

        first_model = model("text-embedding-3-small")
        a, b = base("A", first_model), base("B", first_model)
        c = base("C", model("text-embedding-3-large"))
        content = b"# Chapter\n\nA durable paragraph."
        doc = upload_document(
            client, token, workspace, a, "guide.md", content, "text/markdown"
        )
        original = f"{root}/{a}/documents/{doc['id']}"
        assert client.post(original + "/parse", headers=headers).status_code == 202
        chunks = client.get(original + "/chunks", headers=headers).json()
        assert chunks[0]["status"] == "indexed", chunks
        source_collection = vector_store.vector_collection_name(a)
        point = store.retrieve(
            source_collection, ids=[chunks[0]["id"]], with_vectors=True
        )[0]
        markdown = client.get(original + "/content", headers=headers).content

        def move(url, target, reset=False, auth=headers):
            return client.post(
                url + "/move",
                headers=auth,
                json={
                    "target_knowledge_base_id": target,
                    "allow_vector_reset": reset,
                },
            )

        assert move(original, a).status_code == 422
        _, other = create_active_user(client, token, "other")
        assert move(original, b, auth=auth_headers(other)).status_code in {403, 404}
        assert move(original, "missing").status_code == 404
        with patch.object(
            vector_store.QdrantVectorStore,
            "copy_vectors",
            side_effect=OSError("offline"),
        ):
            failed = move(original, b)
            assert failed.status_code >= 500, failed.text
        assert client.get(original + "/download", headers=headers).content == content
        assert client.get(f"{root}/{b}/documents", headers=headers).json() == []
        assert store.retrieve(source_collection, ids=[point.id])

        with patch.object(
            vector_store, "build_registered_embeddings", side_effect=AssertionError
        ):
            response = move(original, b)
            assert response.status_code == 200, response.text
            moved = response.json()
            assert moved["status"] == "indexed" and moved["chunk_count"] == len(chunks)
            assert client.get(original, headers=headers).status_code == 404
            assert move(original, b).status_code == 404
            assert not store.retrieve(source_collection, ids=[point.id])
            target = f"{root}/{b}/documents/{moved['id']}"
            assert client.get(target + "/download", headers=headers).content == content
            assert client.get(target + "/content", headers=headers).content == markdown
            copied = client.get(target + "/chunks", headers=headers).json()
            assert copied[0]["content"] == chunks[0]["content"]
            assert (
                copied[0]["parent_id"]
                and copied[0]["parent_id"] != chunks[0]["parent_id"]
            )
            assert copied[0]["vector_id"] == copied[0]["id"] != chunks[0]["id"]
            result = store.retrieve(
                vector_store.vector_collection_name(b),
                ids=[copied[0]["id"]],
                with_vectors=True,
            )[0]
            assert result.payload["document_id"] == moved["id"]
            assert result.payload["knowledge_base_id"] == b
            assert result.payload["chunk_id"] == copied[0]["id"]
            assert result.vector == point.vector

            assert move(target, c).status_code == 409
            assert client.get(target, headers=headers).json()["status"] == "indexed"
            reset = move(target, c, True)
            assert reset.status_code == 200, reset.text
            assert reset.json()["status"] == "parsed"
            pending = f"{root}/{c}/documents/{reset.json()['id']}"
            preview = client.get(pending + "/chunks", headers=headers).json()
            assert preview[0]["vector_id"] is None and preview[0]["status"] == "preview"
            assert client.get(pending + "/tasks", headers=headers).json() == []
            assert not store.collection_exists(vector_store.vector_collection_name(c))
        assert client.post(pending + "/index", headers=headers).status_code == 202
        assert client.get(pending, headers=headers).json()["status"] == "indexed"

        qa = upload_document(
            client,
            token,
            workspace,
            a,
            "pairs.csv",
            b"question,answer,source\nWhen?,Monday,Schedule",
            "text/csv",
            import_mode="qa",
        )
        qa_url = f"{root}/{a}/documents/{qa['id']}"
        assert (
            client.post(
                qa_url + "/parse", headers=headers, json={"auto_index": False}
            ).status_code
            == 202
        )
        assert (
            client.patch(qa_url, headers=headers, json={"is_active": False}).status_code
            == 200
        )
        qa_copy = move(qa_url, c).json()
        assert not qa_copy["is_active"] and qa_copy["meta"]["import_mode"] == "qa"
        row = client.get(
            f"{root}/{c}/documents/{qa_copy['id']}/chunks", headers=headers
        ).json()[0]
        assert (row["question"], row["content"], row["source"]) == (
            "When?",
            "Monday",
            "Schedule",
        )

        illustrated = upload_document(
            client,
            token,
            workspace,
            a,
            "diagram.docx",
            b"docx",
            "application/octet-stream",
        )
        illustrated_url = f"{root}/{a}/documents/{illustrated['id']}"
        picture = DocumentAssetDraft(
            "figure", "diagram.png", "image/png", b"image bytes", "Map"
        )
        with patch(
            "app.domain.knowledge.tasks.orchestration.extract_document",
            return_value=("Figure " + asset_marker(0), [picture]),
        ):
            client.post(
                illustrated_url + "/parse", headers=headers, json={"auto_index": False}
            )
        result = move(illustrated_url, b)
        assert result.status_code == 200 and result.json()["status"] == "parsed", (
            result.text
        )
        illustrated_target = f"{root}/{b}/documents/{result.json()['id']}"
        image = client.get(illustrated_target + "/chunks", headers=headers).json()[0][
            "images"
        ][0]
        assert image["id"] != "figure" and image["alt_text"] == "Map"
        assert (
            client.get(
                illustrated_target + "/assets/" + image["id"], headers=headers
            ).content
            == picture.content
        )

        duplicate = upload_document(
            client, token, workspace, a, "guide.md", b"second", "text/markdown"
        )
        duplicate_url = f"{root}/{a}/documents/{duplicate['id']}"
        with patch(
            "app.domain.knowledge.documents.move.get_conflicting_open_task",
            return_value=True,
        ):
            assert move(duplicate_url, b).status_code == 409
        assert move(duplicate_url, c).status_code == 409
        assert (
            client.get(duplicate_url + "/download", headers=headers).content
            == b"second"
        )
        draft = upload_document(
            client,
            token,
            workspace,
            a,
            "draft.md",
            b"draft",
            "text/markdown",
            staged=True,
        )
        assert move(f"{root}/{a}/documents/{draft['id']}", b).status_code == 404
        assert (
            client.patch(
                f"{root}/{b}", headers=headers, json={"status": "archived"}
            ).status_code
            == 200
        )
        assert move(duplicate_url, b).status_code == 403


if __name__ == "__main__":
    main()
