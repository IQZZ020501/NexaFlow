"""Unified detailed knowledge retrieval for API, Agent, and Workflow callers."""

import asyncio
import logging
import time
from datetime import timedelta
from typing import Literal, cast

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.agents.access.permissions import AGENT_RESOURCE_TYPE
from app.domain.knowledge.retrieval import (
    MAX_EVIDENCE_CONTENT_CHARS,
    MAX_RERANK_CHILDREN,
    QUERY_OVERFETCH_FACTOR,
    RankedHit,
    apply_rerank_results,
    bounded_text_chunks,
    parent_evidence,
    reciprocal_rank_fusion,
)
from app.domain.knowledge.service import get_knowledge_model
from app.domain.knowledge.tasks.orchestration import resolve_embedding_model
from app.entities.defaults import new_id, utc_now
from app.entities.knowledge import (
    KnowledgeBase,
    KnowledgeDocumentChunk,
)
from app.entities.knowledge.models import KnowledgeQueryUsage
from app.infra.config.settings import Settings
from app.infra.db.repositories.agents import repository as agents
from app.infra.db.repositories.knowledge import repository as knowledge_base_repository
from app.infra.db.repositories.knowledge import usage
from app.infra.db.repositories.knowledge.documents import vector_exclusions
from app.infra.db.repositories.workflows import repository as workflows
from app.infra.observability.logger import get_logger, log_event
from app.ports.llm import build_embeddings, build_reranker
from app.ports.vector_store import VectorExclusions, query_vectors
from app.schemas.knowledge import (
    KnowledgeQueryHitResponse,
    KnowledgeQueryInspectResponse,
    KnowledgeQueryRequest,
    KnowledgeRetrievalTraceResponse,
)
from app.schemas.knowledge.contracts import KnowledgeUsageResponse

logger = get_logger(__name__)
RerankStatus = Literal["not_configured", "applied", "fallback", "skipped"]


def _elapsed_ms(started_at: float) -> float:
    return round(max(0.0, (time.perf_counter() - started_at) * 1000), 3)


def normalized_cosine_similarity(distance: float | None) -> float | None:
    if distance is None:
        return None
    return max(0.0, min(1.0, 1.0 - distance / 2.0))


async def _query_candidates(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    query: str,
    candidate_limit: int,
    use_vector: bool,
    use_keywords: bool,
    embedding_model: object | None,
    score_threshold: float | None,
    settings: Settings,
    document_ids: set[str] | None = None,
    *,
    query_vector: list[float] | None = None,
    exclusions: VectorExclusions | None = None,
):
    vector_task = None
    if use_vector:
        vector_args = (
            settings,
            knowledge_base.id,
            embedding_model,
            query,
            candidate_limit,
            score_threshold,
        )
        if document_ids is not None:
            vector_args += (document_ids,)
        vector_kwargs = {}
        if query_vector is not None:
            vector_kwargs["query_embedding"] = query_vector
        if exclusions is not None:
            vector_kwargs["exclusions"] = exclusions
        vector_task = asyncio.to_thread(
            query_vectors,
            *vector_args,
            **vector_kwargs,
        )
    keyword_task = None
    if use_keywords:
        keyword_args = (db, knowledge_base, query, candidate_limit)
        if document_ids is not None:
            keyword_args += (document_ids,)
        keyword_task = knowledge_base_repository.query_keyword_chunk_ids(
            *keyword_args,
        )
    if vector_task is not None and keyword_task is not None:
        return await asyncio.gather(vector_task, keyword_task)
    if vector_task is not None:
        return await vector_task, []
    if keyword_task is None:
        return [], []
    return [], await keyword_task


async def _rerank_hits(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    query: str,
    hits: list[tuple[KnowledgeDocumentChunk, RankedHit]],
    settings: Settings,
    user_id: str | None = None,
) -> tuple[list[tuple[KnowledgeDocumentChunk, RankedHit]], RerankStatus]:
    if knowledge_base.reranker_model_id is None:
        return hits, "not_configured"
    if not hits:
        return hits, "skipped"
    try:
        model = await get_knowledge_model(
            db,
            knowledge_base.workspace_id,
            knowledge_base.reranker_model_id,
            "RERANKER",
            user_id=user_id,
        )
    except HTTPException:
        return hits, "fallback"
    if model is None:
        return hits, "fallback"

    await db.rollback()
    candidates = hits[:MAX_RERANK_CHILDREN]
    try:
        provider = build_reranker(settings, model)
        results = await asyncio.to_thread(
            provider.rerank,
            query,
            [chunk.search_text or chunk.content for chunk, _ in candidates],
        )
    except Exception:
        return hits, "fallback"

    ordered = apply_rerank_results(hits, results)
    if ordered is None:
        return hits, "fallback"
    return cast(list[tuple[KnowledgeDocumentChunk, RankedHit]], ordered), "applied"


async def precompute_query_vectors(
    db: AsyncSession,
    knowledge_bases: list[KnowledgeBase],
    query: str,
    settings: Settings,
    *,
    user_id: str | None = None,
) -> dict[str, list[float]]:
    models_by_id: dict[str, object] = {}
    for knowledge_base in knowledge_bases:
        if (
            not knowledge_base.embedding_model_id
            or knowledge_base.embedding_model_id in models_by_id
        ):
            continue
        try:
            model = await resolve_embedding_model(db, knowledge_base, user_id=user_id)
        except Exception:
            continue
        if model is not None:
            models_by_id[knowledge_base.embedding_model_id] = model
    if not models_by_id:
        return {}
    await db.rollback()

    async def embed_one(model_id: str, model: object) -> tuple[str, list[float] | None]:
        try:
            vector = await asyncio.to_thread(
                build_embeddings(settings, model).embed_query,  # type: ignore[arg-type]
                query,
            )
            return model_id, vector
        except Exception:
            return model_id, None

    computed = await asyncio.gather(
        *(embed_one(model_id, model) for model_id, model in models_by_id.items())
    )
    return {
        model_id: vector
        for model_id, vector in computed
        if vector is not None
    }


async def retrieve_knowledge_base(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    payload: KnowledgeQueryRequest,
    settings: Settings,
    *,
    user_id: str | None = None,
    query_vector: list[float] | None = None,
) -> KnowledgeQueryInspectResponse:
    """Run production retrieval once and return hits plus bounded diagnostics."""
    started_at = time.perf_counter()
    trace_id = new_id()
    stage_duration_ms: dict[str, float] = {}
    candidate_limit = payload.limit * QUERY_OVERFETCH_FACTOR
    use_vector = payload.search_mode in {"embedding", "blend"}
    use_keywords = payload.search_mode in {"keywords", "blend"}

    candidate_started_at = time.perf_counter()
    embedding_model = None
    exclusions = None
    if use_vector:
        embedding_model = await resolve_embedding_model(
            db, knowledge_base, user_id=user_id
        )
        if embedding_model is None:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "Embedding model is required.",
            )
        hidden_documents, disabled_points = await vector_exclusions(db, knowledge_base)
        if hidden_documents or disabled_points:
            exclusions = VectorExclusions(hidden_documents, disabled_points)

    await db.rollback()
    qdrant_score_threshold = (
        2.0 * payload.similarity - 1.0
        if payload.similarity is not None and payload.similarity > 0
        else None
    )
    vector_hits, keyword_chunk_ids = await _query_candidates(
        db,
        knowledge_base,
        payload.query,
        candidate_limit,
        use_vector,
        use_keywords,
        embedding_model,
        qdrant_score_threshold,
        settings,
        query_vector=query_vector,
        exclusions=exclusions,
    )
    stage_duration_ms["candidates"] = _elapsed_ms(candidate_started_at)
    entity_started_at = time.perf_counter()
    ranked_hits = reciprocal_rank_fusion(
        vector_hits,
        keyword_chunk_ids,
    )
    chunks = await knowledge_base_repository.list_chunks_by_ids(
        db,
        knowledge_base,
        [hit.chunk_id for hit in ranked_hits],
    )
    chunks_by_id = {chunk.id: chunk for chunk in chunks}
    documents = await knowledge_base_repository.list_active_documents_by_ids(
        db,
        knowledge_base,
        {chunk.document_id for chunk in chunks},
    )
    documents_by_id = {document.id: document for document in documents}
    valid_hits = [
        (chunk, hit)
        for hit in ranked_hits
        if (chunk := chunks_by_id.get(hit.chunk_id)) is not None
        and chunk.document_id in documents_by_id
    ]
    stage_duration_ms["entities"] = _elapsed_ms(entity_started_at)

    rerank_started_at = time.perf_counter()
    ordered_hits, rerank_status = await _rerank_hits(
        db,
        knowledge_base,
        payload.query,
        valid_hits,
        settings,
        user_id,
    )
    stage_duration_ms["rerank"] = _elapsed_ms(rerank_started_at)

    assemble_started_at = time.perf_counter()
    responses: list[KnowledgeQueryHitResponse] = []
    truncated_hits = 0
    if not any(chunk.parent_id for chunk, _ in ordered_hits):
        grouped_hits: dict[
            str,
            list[tuple[KnowledgeDocumentChunk, RankedHit]],
        ] = {}
        for chunk, hit in ordered_hits:
            grouped_hits.setdefault(chunk.document_id, []).append((chunk, hit))
        for document_id, hits in list(grouped_hits.items())[: payload.limit]:
            document = documents_by_id[document_id]
            representative_chunk, representative_hit = hits[0]
            content, content_truncated, contributing_chunk_ids = bounded_text_chunks(
                [
                    (chunk.id, chunk.content)
                    for chunk, _ in sorted(
                        hits,
                        key=lambda item: item[0].chunk_index,
                    )
                ][:20],
                MAX_EVIDENCE_CONTENT_CHARS,
            )
            truncated_hits += int(content_truncated)
            sources = list(representative_hit.sources)
            responses.append(
                KnowledgeQueryHitResponse(
                    chunk_id=representative_chunk.id,
                    document_id=document_id,
                    document_filename=document.filename,
                    chunk_index=representative_chunk.chunk_index,
                    content=content,
                    content_truncated=content_truncated,
                    contributing_chunk_ids=contributing_chunk_ids,
                    kind=representative_chunk.kind,
                    question=(representative_chunk.meta or {}).get("question")
                    if isinstance((representative_chunk.meta or {}).get("question"), str)
                    else None,
                    source=(representative_chunk.meta or {}).get("source")
                    if isinstance((representative_chunk.meta or {}).get("source"), str)
                    else None,
                    distance=representative_hit.distance,
                    similarity=normalized_cosine_similarity(
                        representative_hit.distance
                    ),
                    sources=sources,
                    rerank_score=representative_hit.rerank_score,
                )
            )
    else:
        parents = await knowledge_base_repository.list_parent_chunks_by_ids(
            db,
            knowledge_base,
            {chunk.parent_id for chunk, _ in ordered_hits if chunk.parent_id},
        )
        parents_by_id = {parent.id: parent for parent in parents}
        flat_hits_by_document: dict[
            str,
            list[tuple[KnowledgeDocumentChunk, RankedHit]],
        ] = {}
        for chunk, hit in ordered_hits:
            if chunk.parent_id is None:
                flat_hits_by_document.setdefault(chunk.document_id, []).append(
                    (chunk, hit)
                )

        seen_units: set[tuple[str, str]] = set()
        for chunk, hit in ordered_hits:
            unit = (
                ("parent", chunk.parent_id)
                if chunk.parent_id
                else ("document", chunk.document_id)
            )
            if unit in seen_units:
                continue
            seen_units.add(unit)
            document = documents_by_id[chunk.document_id]
            parent = parents_by_id.get(chunk.parent_id) if chunk.parent_id else None
            if chunk.parent_id and parent is None:
                continue
            evidence_window = (
                parent_evidence(parent, chunk) if parent is not None else None
            )
            if evidence_window is not None:
                content = evidence_window.content
                content_truncated = evidence_window.truncated
                evidence_start_offset = evidence_window.start_offset
                evidence_end_offset = evidence_window.end_offset
                contributing_chunk_ids = [
                    child.id
                    for child, _ in ordered_hits
                    if child.parent_id == parent.id
                ][:20] or [chunk.id]
            else:
                content, content_truncated, contributing_chunk_ids = bounded_text_chunks(
                    [
                        (flat_chunk.id, flat_chunk.content)
                        for flat_chunk, _ in sorted(
                            flat_hits_by_document[chunk.document_id],
                            key=lambda item: item[0].chunk_index,
                        )
                    ],
                    MAX_EVIDENCE_CONTENT_CHARS,
                )
                evidence_start_offset = None
                evidence_end_offset = None
            truncated_hits += int(content_truncated)
            section_path = (
                [
                    value
                    for value in (parent.meta or {}).get("section_path", [])
                    if isinstance(value, str) and value
                ][:12]
                if parent is not None
                and isinstance((parent.meta or {}).get("section_path"), list)
                else []
            )
            sources = list(hit.sources)
            responses.append(
                KnowledgeQueryHitResponse(
                    chunk_id=chunk.id,
                    document_id=chunk.document_id,
                    document_filename=document.filename,
                    parent_id=parent.id if parent else None,
                    parent_title=parent.title if parent else None,
                    parent_index=parent.parent_index if parent else None,
                    section_path=section_path,
                    chunk_index=chunk.chunk_index,
                    content=content,
                    content_truncated=content_truncated,
                    evidence_start_offset=evidence_start_offset,
                    evidence_end_offset=evidence_end_offset,
                    contributing_chunk_ids=contributing_chunk_ids,
                    kind=chunk.kind,
                    question=(chunk.meta or {}).get("question")
                    if isinstance((chunk.meta or {}).get("question"), str)
                    else None,
                    source=(chunk.meta or {}).get("source")
                    if isinstance((chunk.meta or {}).get("source"), str)
                    else None,
                    distance=hit.distance,
                    similarity=normalized_cosine_similarity(hit.distance),
                    sources=sources,
                    rerank_score=hit.rerank_score,
                )
            )
            if len(responses) == payload.limit:
                break
    stage_duration_ms["assemble"] = _elapsed_ms(assemble_started_at)

    duration_ms = _elapsed_ms(started_at)
    bounded_stage_duration_ms = {
        stage: min(duration_ms, duration)
        for stage, duration in stage_duration_ms.items()
    }
    trace = KnowledgeRetrievalTraceResponse(
        trace_id=trace_id,
        search_mode=payload.search_mode,
        limit=payload.limit,
        min_similarity=payload.similarity,
        max_distance=(
            2.0 * (1.0 - payload.similarity)
            if payload.similarity is not None
            else None
        ),
        vector_candidates=len(vector_hits),
        keyword_candidates=len(keyword_chunk_ids),
        fused_candidates=len(ranked_hits),
        rerank_status=rerank_status,
        returned_hits=len(responses),
        truncated_hits=truncated_hits,
        duration_ms=duration_ms,
        stage_duration_ms=bounded_stage_duration_ms,
    )
    log_event(
        logger,
        logging.INFO,
        "Knowledge query completed.",
        trace_id=trace.trace_id,
        knowledge_base_id=knowledge_base.id,
        search_mode=trace.search_mode,
        vector_candidates=trace.vector_candidates,
        keyword_candidates=trace.keyword_candidates,
        fused_candidates=trace.fused_candidates,
        rerank_status=trace.rerank_status,
        returned_hits=trace.returned_hits,
        truncated_hits=trace.truncated_hits,
        duration_ms=trace.duration_ms,
    )
    return KnowledgeQueryInspectResponse(
        hits=responses,
        trace=trace,
    )


async def query_knowledge_base(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    payload: KnowledgeQueryRequest,
    settings: Settings,
    *,
    user_id: str | None = None,
) -> list[KnowledgeQueryHitResponse]:
    return (
        await retrieve_knowledge_base(
            db, knowledge_base, payload, settings, user_id=user_id
        )
    ).hits


async def record_retrieval_usage(
    db: AsyncSession,
    results: list[tuple[KnowledgeBase, KnowledgeQueryInspectResponse | None]],
    query: str,
    user_id: str | None,
) -> None:
    """Finish an API/tool retrieval session. Never store public interaction text."""
    try:
        events = [
            KnowledgeQueryUsage(
                id=result.trace.trace_id,
                workspace_id=base.workspace_id,
                knowledge_base_id=base.id,
                duration_ms=result.trace.duration_ms,
                first_document_id=result.hits[0].document_id if result.hits else None,
                user_id=user_id if not result.hits else None,
                missed_query=query[:512] if user_id and not result.hits else None,
            )
            for base, result in results if result is not None
        ]
        if events:
            await usage.append_usage(db, events, utc_now() - timedelta(days=30))
            await db.commit()
    except Exception:
        await db.rollback()
        log_event(logger, logging.WARNING, "Knowledge usage recording failed.")


async def knowledge_usage(db: AsyncSession, base: KnowledgeBase, user_id: str) -> KnowledgeUsageResponse:
    summary = await usage.usage_summary(db, base, user_id, utc_now() - timedelta(days=30))
    linked = []
    offset = 0
    while True:
        visible = await agents.list_agents(db, base.workspace_id, user_id, AGENT_RESOURCE_TYPE, False, 100, offset)
        bindings = await agents.list_binding_map(db, [app.id for app in visible])
        graphs = await workflows.list_draft_graphs(
            db, base.workspace_id, [app.id for app in visible if app.app_type == "workflow"]
        )
        for app in visible:
            if base.id in bindings[app.id] or _uses_knowledge(graphs.get(app.id, {}), base.id):
                linked.append({"id": app.id, "name": app.name, "app_type": app.app_type})
        if len(visible) < 100:
            break
        offset += len(visible)
    return KnowledgeUsageResponse(**summary, applications=linked)


def _uses_knowledge(graph: dict, base_id: str) -> bool:
    for node in graph.get("nodes", []):
        data = node.get("data") or {}
        if data.get("type") == "knowledge":
            config = data.get("config") or {}
            if config.get("knowledge_base_id") == base_id or base_id in (config.get("knowledge_base_ids") or []):
                return True
    return False


__all__ = [
    "knowledge_usage",
    "record_retrieval_usage",
    "precompute_query_vectors",
    "query_knowledge_base",
    "retrieve_knowledge_base",
]
