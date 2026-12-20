"""Vector store port.

Business code imports the value types and delegates from here instead of
``app.adapters.rag.vector_store``. The protocol documents the contract;
``build_vector_store`` is the composition point for the concrete backend
(Qdrant today). Adapters and infra are never imported at module load.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Protocol

if TYPE_CHECKING:
    from app.entities.models import RegisteredModel
    from app.infra.config.settings import Settings


@dataclass(frozen=True)
class VectorChunk:
    id: str
    document_id: str
    document_filename: str
    chunk_index: int
    content: str
    document_metadata: dict[str, Any]


@dataclass(frozen=True)
class VectorHit:
    chunk_id: str
    distance: float | None


@dataclass(frozen=True)
class VectorExclusions:
    document_ids: list[str]
    point_ids: list[str]


class VectorStore(Protocol):

    def check_health(self) -> None: ...

    def delete_vector_collection(self, knowledge_base_id: str) -> None: ...

    def delete_vectors(
        self,
        knowledge_base_id: str,
        vector_ids: list[str],
    ) -> None: ...

    def copy_vectors(
        self,
        workspace_id: str,
        source_base_id: str,
        source_document_id: str,
        target_base_id: str,
        chunks_by_vector_id: dict[str, VectorChunk],
    ) -> None: ...

    def upsert_vectors(
        self,
        knowledge_base_id: str,
        workspace_id: str,
        embedding_model: RegisteredModel,
        chunks: list[VectorChunk],
    ) -> None: ...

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
    ) -> list[VectorHit]: ...


def build_vector_store(settings: Settings) -> VectorStore:
    from app.adapters.rag.vector_store import QdrantVectorStore

    return QdrantVectorStore(settings)


def check_vector_store_health(settings: Settings) -> None:
    build_vector_store(settings).check_health()


def delete_vector_collection(settings: Settings, knowledge_base_id: str) -> None:
    build_vector_store(settings).delete_vector_collection(knowledge_base_id)


def delete_vectors(
    settings: Settings,
    knowledge_base_id: str,
    vector_ids: list[str],
) -> None:
    build_vector_store(settings).delete_vectors(knowledge_base_id, vector_ids)


def upsert_vectors(
    settings: Settings,
    knowledge_base_id: str,
    workspace_id: str,
    embedding_model: RegisteredModel,
    chunks: list[VectorChunk],
) -> None:
    build_vector_store(settings).upsert_vectors(
        knowledge_base_id,
        workspace_id,
        embedding_model,
        chunks,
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
    return build_vector_store(settings).query_vectors(
        knowledge_base_id,
        embedding_model,
        query,
        limit,
        score_threshold,
        document_ids,
        query_embedding=query_embedding,
        exclusions=exclusions,
    )


__all__ = [
    "VectorChunk",
    "VectorExclusions",
    "VectorHit",
    "VectorStore",
    "build_vector_store",
    "check_vector_store_health",
    "delete_vector_collection",
    "delete_vectors",
    "query_vectors",
    "upsert_vectors",
]
