from __future__ import annotations

import logging
import time
from collections import OrderedDict
from functools import cache
from threading import Lock
from typing import TYPE_CHECKING, Any, cast

from qdrant_client import QdrantClient, models
from qdrant_client.http.exceptions import UnexpectedResponse
from qdrant_client.local.qdrant_local import QdrantLocal

if TYPE_CHECKING:
    from app.entities.models import RegisteredModel
from app.adapters.llm.runtime import build_registered_embeddings
from app.infra.config.settings import Settings
from app.infra.observability.errors import log_error
from app.infra.observability.logger import get_logger, log_event
from app.ports.vector_store import (
    VectorChunk,
    VectorExclusions,
    VectorHit,
)

logger = get_logger(__name__)

QDRANT_UPLOAD_BATCH_SIZE = 64
_COLLECTION_CACHE_SECONDS = 60
_COLLECTION_CACHE_LIMIT = 512
_collection_cache: OrderedDict[tuple[QdrantClient, str], tuple[float, int]] = OrderedDict()
_collection_cache_lock = Lock()


def _forget_collection(client: QdrantClient, collection_name: str) -> None:
    with _collection_cache_lock:
        _collection_cache.pop((client, collection_name), None)


def vector_collection_name(knowledge_base_id: str) -> str:
    return f"kb_{knowledge_base_id.replace('-', '')}"


def validate_embedding_vectors(
    vectors: list[list[float]],
    expected_count: int,
) -> None:
    vector_size = len(vectors[0]) if vectors else 0
    if (
        len(vectors) != expected_count
        or vector_size == 0
        or any(len(vector) != vector_size for vector in vectors)
    ):
        raise ValueError("Embedding provider returned invalid vectors.")


@cache
def _build_qdrant_client(qdrant_url: str, qdrant_api_key: str) -> QdrantClient:
    if qdrant_url == ":memory:":
        log_event(logger, logging.INFO, "Qdrant client created.", mode="memory")
        return QdrantClient(location=":memory:")
    log_event(logger, logging.INFO, "Qdrant client created.", url=qdrant_url)
    return QdrantClient(url=qdrant_url, api_key=qdrant_api_key or None)


def _client(settings: Settings) -> QdrantClient:
    return _build_qdrant_client(settings.qdrant_url, settings.qdrant_api_key)


def check_vector_store_health(settings: Settings) -> None:
    """Verify that the configured Qdrant service accepts an API request."""
    _client(settings).get_collections()


def _ensure_collection(
    client: QdrantClient,
    collection_name: str,
    vector_size: int,
) -> None:
    key = (client, collection_name)
    with _collection_cache_lock:
        cached = _collection_cache.get(key)
        if cached and cached[0] > time.monotonic() and cached[1] == vector_size:
            _collection_cache.move_to_end(key)
            return
    _configure_collection(client, collection_name, vector_size)
    with _collection_cache_lock:
        _collection_cache[key] = (time.monotonic() + _COLLECTION_CACHE_SECONDS, vector_size)
        _collection_cache.move_to_end(key)
        if len(_collection_cache) > _COLLECTION_CACHE_LIMIT:
            _collection_cache.popitem(last=False)


def _ensure_document_index(client, collection_name, payload_schema) -> None:
    if "document_id" not in payload_schema:
        # In-memory Qdrant does not support payload indexes.
        if isinstance(getattr(client, "_client", None), QdrantLocal):
            return
        client.create_payload_index(
            collection_name, "document_id", models.PayloadSchemaType.KEYWORD, wait=True
        )


def _configure_collection(client: QdrantClient, collection_name: str, vector_size: int) -> None:
    collection_created_concurrently = False
    if not client.collection_exists(collection_name):
        try:
            created = client.create_collection(
                collection_name,
                vectors_config=models.VectorParams(
                    size=vector_size,
                    distance=models.Distance.COSINE,
                ),
            )
        except UnexpectedResponse as exc:
            if exc.status_code != 409:
                log_error(
                    logger,
                    "Qdrant collection creation failed.",
                    exc,
                    collection_name=collection_name,
                    vector_size=vector_size,
                )
                raise
            log_event(
                logger,
                logging.INFO,
                "Qdrant collection created concurrently by another process.",
                collection_name=collection_name,
            )
            collection_created_concurrently = True
        else:
            if created:
                _ensure_document_index(client, collection_name, {})
                log_event(
                    logger,
                    logging.INFO,
                    "Qdrant collection created.",
                    collection_name=collection_name,
                    vector_size=vector_size,
                )
                return

    vectors_config: models.VectorParams | dict[str, models.VectorParams] | None = None
    for attempt in range(3):
        try:
            info = client.get_collection(collection_name)
            vectors_config = info.config.params.vectors
            break
        except UnexpectedResponse as exc:
            if (
                not collection_created_concurrently
                or exc.status_code != 500
                or attempt == 2
            ):
                raise
            # ponytail: three short retries cover Qdrant's post-create metadata window.
            time.sleep(0.05)
    if (
        not isinstance(vectors_config, models.VectorParams)
        or vectors_config.size != vector_size
    ):
        log_error(
            logger,
            "Qdrant collection vector size mismatch.",
            None,
            collection_name=collection_name,
            expected_size=vector_size,
        )
        raise ValueError(
            f"Qdrant collection {collection_name!r} uses a different vector size."
        )
    if hasattr(info, "payload_schema"):
        _ensure_document_index(client, collection_name, info.payload_schema)


def delete_vector_collection(settings: Settings, knowledge_base_id: str) -> None:
    client = _client(settings)
    collection_name = vector_collection_name(knowledge_base_id)
    _forget_collection(client, collection_name)
    if client.collection_exists(collection_name):
        client.delete_collection(collection_name)
        log_event(
            logger,
            logging.INFO,
            "Qdrant collection deleted.",
            knowledge_base_id=knowledge_base_id,
            collection_name=collection_name,
        )
    else:
        log_event(
            logger,
            logging.INFO,
            "Qdrant collection absent, nothing to delete.",
            knowledge_base_id=knowledge_base_id,
            collection_name=collection_name,
        )


def delete_vectors(
    settings: Settings,
    knowledge_base_id: str,
    vector_ids: list[str],
) -> None:
    if not vector_ids:
        return
    client = _client(settings)
    collection_name = vector_collection_name(knowledge_base_id)
    if client.collection_exists(collection_name):
        client.delete(collection_name, points_selector=vector_ids, wait=True)
        log_event(
            logger,
            logging.INFO,
            "Qdrant vectors deleted.",
            knowledge_base_id=knowledge_base_id,
            collection_name=collection_name,
            vector_count=len(vector_ids),
        )
    else:
        log_event(
            logger,
            logging.INFO,
            "Qdrant collection absent, vectors already gone.",
            knowledge_base_id=knowledge_base_id,
            collection_name=collection_name,
            vector_count=len(vector_ids),
        )


def upsert_vectors(
    settings: Settings,
    knowledge_base_id: str,
    workspace_id: str,
    embedding_model: RegisteredModel,
    chunks: list[VectorChunk],
) -> None:
    if not chunks:
        return
    embeddings = build_registered_embeddings(embedding_model, settings)
    vectors = embeddings.embed_documents([chunk.content for chunk in chunks])
    try:
        validate_embedding_vectors(vectors, len(chunks))
    except ValueError as exc:
        vector_size = len(vectors[0]) if vectors else 0
        log_error(
            logger,
            "Embedding provider returned invalid document vectors.",
            None,
            source="external",
            expected_count=len(chunks),
            received_count=len(vectors),
            vector_size=vector_size,
        )
        raise ValueError("Embedding provider returned invalid document vectors.") from exc

    _write_vectors(_client(settings), knowledge_base_id, workspace_id, chunks, vectors)


def _write_vectors(
    client: QdrantClient,
    knowledge_base_id: str,
    workspace_id: str,
    chunks: list[VectorChunk],
    vectors: list[list[float]],
) -> None:
    collection_name = vector_collection_name(knowledge_base_id)
    _ensure_collection(client, collection_name, len(vectors[0]))
    started = time.monotonic()
    try:
        client.upload_points(
            collection_name,
            points=[
                models.PointStruct(
                    id=chunk.id,
                    vector=vector,
                    payload={
                        **{
                            key: value
                            for key, value in chunk.document_metadata.items()
                            if isinstance(value, (str, int, float, bool))
                        },
                        "chunk_id": chunk.id,
                        "workspace_id": workspace_id,
                        "knowledge_base_id": knowledge_base_id,
                        "document_id": chunk.document_id,
                        "document_filename": chunk.document_filename,
                        "chunk_index": chunk.chunk_index,
                    },
                )
                for chunk, vector in zip(chunks, vectors, strict=True)
            ],
            batch_size=QDRANT_UPLOAD_BATCH_SIZE,
            wait=True,
        )
    except Exception as exc:
        _forget_collection(client, collection_name)
        log_error(
            logger,
            "Qdrant vector upsert failed.",
            exc,
            collection_name=collection_name,
            knowledge_base_id=knowledge_base_id,
            vector_count=len(chunks),
        )
        raise
    log_event(
        logger,
        logging.INFO,
        "Qdrant vectors upserted.",
        collection_name=collection_name,
        knowledge_base_id=knowledge_base_id,
        vector_count=len(chunks),
        duration_ms=round((time.monotonic() - started) * 1000, 1),
    )


def query_vectors(
    settings: Settings,
    knowledge_base_id: str,
    embedding_model: RegisteredModel,
    query: str,
    limit: int,
    score_threshold: float | None = None,
    document_ids: set[str] | None = None,
    *,
    query_embedding: list[float] | None = None,
    exclusions: VectorExclusions | None = None,
) -> list[VectorHit]:
    if limit <= 0 or (document_ids is not None and not document_ids):
        return []
    client = _client(settings)
    collection_name = vector_collection_name(knowledge_base_id)
    if settings.qdrant_url == ":memory:" and not client.collection_exists(collection_name):
        return []

    resolved_embedding = (
        query_embedding
        if query_embedding is not None
        else build_registered_embeddings(
            embedding_model,
            settings,
        ).embed_query(query)
    )
    started = time.monotonic()
    try:
        query_kwargs: dict[str, Any] = {}
        if score_threshold is not None:
            # Qdrant uses a strict cutoff for float32 cosine scores. Include
            # boundary candidates, then enforce the exact minimum below.
            query_kwargs["score_threshold"] = score_threshold - 2**-23
        must = []
        must_not = []
        if document_ids is not None:
            must.append(
                models.FieldCondition(key="document_id", match=models.MatchAny(any=sorted(document_ids)))
            )
        if exclusions and exclusions.document_ids:
            must_not.append(
                models.FieldCondition(key="document_id", match=models.MatchAny(any=exclusions.document_ids))
            )
        if exclusions and exclusions.point_ids:
            must_not.append(models.HasIdCondition(has_id=exclusions.point_ids))
        if must or must_not:
            query_kwargs["query_filter"] = models.Filter(must=must or None, must_not=must_not or None)
        results = client.query_points(
            collection_name,
            # qdrant-client accepts NearestQuery at runtime; older IDE stubs
            # narrow the query parameter to point IDs only.
            query=cast(
                Any,
                models.NearestQuery(
                    nearest=resolved_embedding,
                    mmr=models.Mmr(diversity=0.5, candidates_limit=limit * 2),
                ),
            ),
            limit=limit,
            with_payload=["chunk_id"],
            **query_kwargs,
        ).points
    except UnexpectedResponse as exc:
        if exc.status_code == 404:
            _forget_collection(client, collection_name)
            return []
        log_error(
            logger,
            "Qdrant vector query failed.",
            exc,
            collection_name=collection_name,
            knowledge_base_id=knowledge_base_id,
            query_limit=limit,
            duration_ms=round((time.monotonic() - started) * 1000, 1),
        )
        raise
    except ValueError as exc:
        if "not found" in str(exc).lower():
            return []
        log_error(
            logger,
            "Qdrant vector query failed.",
            exc,
            collection_name=collection_name,
            knowledge_base_id=knowledge_base_id,
            query_limit=limit,
            duration_ms=round((time.monotonic() - started) * 1000, 1),
        )
        raise
    except Exception as exc:
        log_error(
            logger,
            "Qdrant vector query failed.",
            exc,
            collection_name=collection_name,
            knowledge_base_id=knowledge_base_id,
            query_limit=limit,
            duration_ms=round((time.monotonic() - started) * 1000, 1),
        )
        raise
    hits: list[VectorHit] = []
    for point in results:
        if score_threshold is not None and point.score < score_threshold:
            continue
        if not isinstance(point.payload, dict):
            continue
        chunk_id = point.payload.get("chunk_id")
        if not isinstance(chunk_id, str):
            continue
        # Qdrant COSINE reports cosine similarity (1 = identical); expose
        # cosine distance (1 - score, [0, 2]) so lower is more similar.
        hits.append(VectorHit(chunk_id=chunk_id, distance=1.0 - point.score))
    return hits


class QdrantVectorStore:
    """Adapter implementing the ``app.ports.vector_store.VectorStore`` contract."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings

    def check_health(self) -> None:
        check_vector_store_health(self._settings)

    def delete_vector_collection(self, knowledge_base_id: str) -> None:
        delete_vector_collection(self._settings, knowledge_base_id)

    def delete_vectors(
        self,
        knowledge_base_id: str,
        vector_ids: list[str],
    ) -> None:
        delete_vectors(self._settings, knowledge_base_id, vector_ids)

    def copy_vectors(
        self,
        workspace_id: str,
        source_base_id: str,
        source_document_id: str,
        target_base_id: str,
        chunks_by_vector_id: dict[str, VectorChunk],
    ) -> None:
        client = _client(self._settings)
        source = vector_collection_name(source_base_id)
        ids = list(chunks_by_vector_id)
        for start in range(0, len(ids), QDRANT_UPLOAD_BATCH_SIZE):
            batch = ids[start : start + QDRANT_UPLOAD_BATCH_SIZE]
            points = client.retrieve(source, ids=batch, with_vectors=True, with_payload=True)
            vectors = {}
            for point in points:
                payload = point.payload or {}
                if (
                    payload.get("workspace_id") != workspace_id
                    or payload.get("knowledge_base_id") != source_base_id
                    or payload.get("document_id") != source_document_id
                    or payload.get("chunk_id") != str(point.id)
                    or not isinstance(point.vector, list)
                ):
                    raise ValueError("Invalid source document vector.")
                vectors[str(point.id)] = point.vector
            if vectors.keys() != set(batch):
                raise ValueError("Missing source document vector.")
            ordered = [vectors[key] for key in batch]
            validate_embedding_vectors(ordered, len(batch))
            _write_vectors(
                client, target_base_id, workspace_id,
                [chunks_by_vector_id[key] for key in batch], ordered,
            )

    def upsert_vectors(
        self,
        knowledge_base_id: str,
        workspace_id: str,
        embedding_model: RegisteredModel,
        chunks: list[VectorChunk],
    ) -> None:
        upsert_vectors(
            self._settings,
            knowledge_base_id,
            workspace_id,
            embedding_model,
            chunks,
        )

    def query_vectors(
        self,
        knowledge_base_id: str,
        embedding_model: RegisteredModel,
        query: str,
        limit: int,
        score_threshold: float | None = None,
        document_ids: set[str] | None = None,
        *,
        query_embedding: list[float] | None = None,
        exclusions: VectorExclusions | None = None,
    ) -> list[VectorHit]:
        return query_vectors(
            self._settings,
            knowledge_base_id,
            embedding_model,
            query,
            limit,
            score_threshold,
            document_ids,
            query_embedding=query_embedding,
            exclusions=exclusions,
        )
