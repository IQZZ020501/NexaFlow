from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, StringConstraints

from app.schemas.identity.contracts import UserResponse
from app.schemas.time import AppDateTime


class KnowledgeBaseResponse(BaseModel):
    id: str
    workspace_id: str
    name: str
    folder_id: str | None = None
    description: str
    status: str
    embedding_model_id: str | None
    reranker_model_id: str | None
    created_by_user_id: str
    created_at: AppDateTime
    updated_at: AppDateTime
    permission: str


class KnowledgeBaseListItemResponse(KnowledgeBaseResponse):
    created_by_name: str | None = None
    created_by_username: str | None = None
    document_count: int
    char_count: int


class KnowledgeBaseCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=2000)
    embedding_model_id: str | None = Field(default=None, max_length=36)
    reranker_model_id: str | None = Field(default=None, max_length=36)


class KnowledgeBaseUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    status: str | None = Field(default=None, max_length=20)
    embedding_model_id: str | None = Field(default=None, max_length=36)
    reranker_model_id: str | None = Field(default=None, max_length=36)


class KnowledgeModelTestRequest(BaseModel):
    query: str = Field(default="Hello", min_length=1, max_length=1000)
    documents: list[str] = Field(default_factory=lambda: ["Hello"], max_length=20)


class KnowledgeModelTestResponse(BaseModel):
    embedding_model_id: str
    embedding_dimensions: int
    reranker_model_id: str | None = None
    reranker_results: int = 0


class ResourcePermissionResponse(BaseModel):
    user: UserResponse
    permission: str


class ResourcePermissionUpsertRequest(BaseModel):
    permission: str = Field(min_length=1, max_length=20)


class KnowledgeBaseOwnerTransferRequest(BaseModel):
    user_id: str = Field(min_length=1, max_length=36)


class KnowledgeAttachmentResponse(BaseModel):
    id: str
    workspace_id: str
    knowledge_base_id: str
    filename: str
    content_type: str
    size_bytes: int
    status: str
    created_by_user_id: str
    created_at: AppDateTime
    updated_at: AppDateTime


KnowledgeImportMode = Literal["document", "qa"]


class DocumentOrganizationRequest(BaseModel):
    action: Literal["create_folder", "remove_folder", "move", "trash", "restore", "rollback"]
    folder: str = Field(default="", max_length=512)
    document_ids: list[Annotated[str, StringConstraints(min_length=1, max_length=36)]] = Field(
        default_factory=list, max_length=200,
    )


class KnowledgeDocumentCreateRequest(BaseModel):
    folders: dict[str, str] = Field(default_factory=dict, max_length=30)
    attachment_ids: list[str] = Field(min_length=1, max_length=30)
    staged: bool = True
    quick_import: bool = False
    replacements: dict[str, str] = Field(default_factory=dict, max_length=30)
    import_mode: KnowledgeImportMode = "document"


class KnowledgeDocumentResponse(BaseModel):
    id: str
    workspace_id: str
    knowledge_base_id: str
    filename: str
    content_type: str
    size_bytes: int
    attachment_id: str | None = None
    meta: dict[str, Any]
    status: str
    is_active: bool = True
    chunk_count: int = 0
    last_error: str | None = None
    created_by_user_id: str
    created_at: AppDateTime
    updated_at: AppDateTime


class KnowledgeDocumentMoveRequest(BaseModel):
    target_knowledge_base_id: str = Field(min_length=1, max_length=36)
    allow_vector_reset: bool = False


class KnowledgeDocumentStatusUpdateRequest(BaseModel):
    is_active: bool


class KnowledgeDocumentParseRequest(BaseModel):
    recognize_scans: bool = Field(default=False, strict=True)
    strategy: Literal["flat", "hierarchical"] = "hierarchical"
    chunk_size: int = Field(default=1200, ge=100, le=8000)
    chunk_overlap: int = Field(default=150, ge=0, le=2000)
    split_separator: str = Field(default="\n\n", min_length=1, max_length=16)
    cleaning_rules: list[str] = Field(
        default_factory=lambda: ["trim_lines", "remove_empty_lines"],
        max_length=3,
    )
    auto_index: bool = True


KnowledgeDocumentIndexScope = Literal["all", "unsuccessful", "failed"]


class KnowledgeDocumentIndexBatchRequest(BaseModel):
    scope: KnowledgeDocumentIndexScope


class KnowledgeDocumentIndexBatchResponse(BaseModel):
    queued_count: int


class KnowledgeAssetResponse(BaseModel):
    id: str
    kind: Literal["image"]
    filename: str
    content_type: str
    size_bytes: int
    alt_text: str


class KnowledgeChunkEditRequest(BaseModel):
    action: Literal["update", "add", "split", "merge", "delete", "enable", "disable"]
    chunk_id: str = Field(min_length=1, max_length=36)
    next_id: str | None = Field(default=None, max_length=36)
    updated_at: AppDateTime
    content: str = Field(default="", max_length=16000)
    question: str = Field(default="", max_length=2000)
    second: str = Field(default="", max_length=16000)


class KnowledgeDocumentChunkResponse(BaseModel):
    disabled: bool = False
    id: str
    workspace_id: str
    knowledge_base_id: str
    document_id: str
    parent_id: str | None = None
    parent_title: str | None = None
    parent_index: int | None = None
    chunk_index: int
    start_offset: int | None = None
    end_offset: int | None = None
    content: str
    kind: Literal["document", "qa"] = "document"
    question: str | None = None
    source: str | None = None
    row_number: int | None = None
    char_count: int
    token_count: int
    vector_id: str | None = None
    status: str
    images: list[KnowledgeAssetResponse] = Field(default_factory=list)
    created_at: AppDateTime
    updated_at: AppDateTime


class KnowledgeDocumentParagraphProblemRequest(BaseModel):
    content: str = Field(min_length=1, max_length=2000)


class KnowledgeDocumentParagraphRequest(BaseModel):
    title: str = Field(default="", max_length=500)
    content: str = Field(min_length=1)
    problem_list: list[KnowledgeDocumentParagraphProblemRequest] = Field(default_factory=list)




class KnowledgeTaskResponse(BaseModel):
    id: str
    workspace_id: str
    knowledge_base_id: str
    document_id: str | None = None
    document_filename: str | None = None
    task_type: str
    status: str
    attempts: int
    max_attempts: int
    total_items: int
    processed_items: int
    last_error: str | None = None
    created_by_user_id: str
    started_at: AppDateTime | None = None
    finished_at: AppDateTime | None = None
    created_at: AppDateTime
    updated_at: AppDateTime


KnowledgeDocumentSort = Literal["filename", "created_at", "updated_at", "size_bytes", "chunk_count"]
KnowledgeDocumentStatusFilter = Literal[
    "indexed", "indexing", "pending", "failed", "ready", "inactive",
    "stale", "uploaded", "processing", "parsed", "parse_failed", "index_failed",
]


class KnowledgeDocumentSummaryResponse(BaseModel):
    stale: int = 0
    uploaded: int = 0
    ready: int = 0
    inactive: int = 0
    parsed: int = 0
    parse_failed: int = 0
    index_failed: int = 0
    total: int = 0
    indexed: int = 0
    indexing: int = 0
    queued: int = 0
    pending: int = 0
    failed: int = 0
    processing: int = 0


class KnowledgeDocumentPageResponse(BaseModel):
    folders: list[str] = Field(default_factory=list)
    items: list[KnowledgeDocumentResponse]
    total: int
    summary: KnowledgeDocumentSummaryResponse
    active_rebuild_task: KnowledgeTaskResponse | None = None
    document_tasks: list[KnowledgeTaskResponse] = Field(default_factory=list)


class KnowledgeDocumentOptionResponse(BaseModel):
    folder: str = ""
    content_hash: str | None = None
    id: str
    filename: str
    is_active: bool


class KnowledgeTaskPageResponse(BaseModel):
    items: list[KnowledgeTaskResponse]
    total: int
    has_processing: bool


class KnowledgeTaskBulkDeleteRequest(BaseModel):
    task_ids: list[
        Annotated[
            str,
            StringConstraints(strip_whitespace=True, min_length=1, max_length=36),
        ]
    ] = Field(min_length=1, max_length=200)


class KnowledgeTaskBulkDeleteResponse(BaseModel):
    deleted_task_ids: list[str]


class KnowledgeQueryRequest(BaseModel):
    query: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=2000),
    ]
    limit: int = Field(default=5, ge=1, le=20)
    search_mode: Literal["embedding", "keywords", "blend"] = "blend"
    # 归一化余弦相似度阈值（0–1，保留相似度不低于该值的命中）
    similarity: float | None = Field(default=None, ge=0, le=1)


class KnowledgeQueryHitResponse(BaseModel):
    chunk_id: str
    document_id: str
    document_filename: str
    parent_id: str | None = None
    parent_title: str | None = None
    parent_index: int | None = None
    section_path: list[str] = Field(default_factory=list, max_length=12)
    chunk_index: int
    content: str
    content_truncated: bool = False
    evidence_start_offset: int | None = Field(default=None, ge=0)
    evidence_end_offset: int | None = Field(default=None, ge=0)
    contributing_chunk_ids: list[str] = Field(default_factory=list, max_length=20)
    distance: float | None = None
    similarity: float | None = Field(default=None, ge=0, le=1)
    kind: Literal["document", "qa"] = "document"
    question: str | None = None
    source: str | None = None
    sources: list[str] = Field(default_factory=list, max_length=4)
    rerank_score: float | None = None


class KnowledgeRetrievalTraceResponse(BaseModel):
    trace_id: str
    search_mode: Literal["embedding", "keywords", "blend"]
    limit: int = Field(ge=1, le=20)
    min_similarity: float | None = Field(default=None, ge=0, le=1)
    max_distance: float | None = Field(default=None, ge=0, le=2)
    vector_candidates: int = Field(ge=0)
    keyword_candidates: int = Field(ge=0)
    fused_candidates: int = Field(ge=0)
    rerank_status: Literal["not_configured", "applied", "fallback", "skipped"]
    returned_hits: int = Field(ge=0)
    truncated_hits: int = Field(default=0, ge=0)
    duration_ms: float = Field(ge=0)
    stage_duration_ms: dict[str, float] = Field(max_length=12)


class KnowledgeQueryInspectResponse(BaseModel):
    hits: list[KnowledgeQueryHitResponse]
    trace: KnowledgeRetrievalTraceResponse


KnowledgeEvaluationId = Annotated[str, Field(min_length=1, max_length=36)]


class KnowledgeEvaluationCaseCreateRequest(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    expected_document_ids: list[KnowledgeEvaluationId] = Field(
        min_length=1,
        max_length=20,
    )


class KnowledgeEvaluationCaseResponse(BaseModel):
    id: str
    workspace_id: str
    knowledge_base_id: str
    question: str
    expected_document_ids: list[str]
    created_by_user_id: str
    created_at: AppDateTime
    updated_at: AppDateTime


class KnowledgeEvaluationRunRequest(BaseModel):
    case_ids: list[KnowledgeEvaluationId] = Field(min_length=1, max_length=200)
    limit: int = Field(default=5, ge=1, le=20)
    search_mode: Literal["embedding", "keywords", "blend"] = "blend"
    similarity: float | None = Field(default=None, ge=0, le=1)


class KnowledgeEvaluationResultResponse(BaseModel):
    id: str
    case_id: str
    question: str
    returned_document_ids: list[str]
    returned_chunk_ids: list[str]
    hit_at_k: int
    recall_at_k: float
    reciprocal_rank: float
    ndcg_at_k: float
    latency_ms: float
    trace: dict[str, Any]
    error: str | None
    created_at: AppDateTime


class KnowledgeEvaluationSummaryResponse(BaseModel):
    task: KnowledgeTaskResponse
    count: int
    failed_count: int
    mean_hit_at_k: float
    mean_recall_at_k: float
    mean_reciprocal_rank: float
    mean_ndcg_at_k: float
    p50_latency_ms: float
    p95_latency_ms: float
    results: list[KnowledgeEvaluationResultResponse]


class KnowledgeUsageDocument(BaseModel):
    id: str
    filename: str
    count: int


class KnowledgeUsageMiss(BaseModel):
    question: str
    count: int


class KnowledgeLinkedApp(BaseModel):
    id: str
    name: str
    app_type: Literal["agent", "workflow"]


class KnowledgeUsageResponse(BaseModel):
    applications: list[KnowledgeLinkedApp]
    queries: int
    hits: int
    average_ms: float
    indexed_tokens: int
    documents: list[KnowledgeUsageDocument]
    misses: list[KnowledgeUsageMiss]


class KnowledgeWebSyncRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2048)
    folder: str = Field(default="", max_length=512)


class KnowledgeWebSyncResponse(BaseModel):
    document_id: str
    changed: bool
