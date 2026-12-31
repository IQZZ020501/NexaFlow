from datetime import date
from typing import Annotated, Any, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from app.schemas.identity.contracts import UserResponse
from app.schemas.projects import ChatConversationMetadata
from app.schemas.time import AppDateTime
from app.schemas.tools.contracts import ToolRefSchema
from app.schemas.tools.integrations import IntegrationProvider


class AgentMcpToolRef(BaseModel):
    server_id: str = Field(min_length=1, max_length=36)
    tool_name: str = Field(min_length=1, max_length=255)


class AgentSkillRefSchema(BaseModel):
    skill_id: str = Field(min_length=1, max_length=36)
    version_id: str = Field(min_length=1, max_length=36)


AppType = Literal["agent", "workflow"]
PublicationScope = Literal["workspace", "private"]

FileUploadType = Literal["document", "image", "audio"]


class AgentFileUploadSetting(BaseModel):
    file_upload_type: list[FileUploadType] = Field(
        default_factory=lambda: ["document", "image"],
        min_length=1,
        max_length=3,
    )

    @model_validator(mode="after")
    def validate_unique_file_upload_types(self) -> "AgentFileUploadSetting":
        if len(self.file_upload_type) != len(set(self.file_upload_type)):
            raise ValueError("Upload file types must be unique.")
        return self


class QuickTask(BaseModel):
    title: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=32)
    ]
    prompt: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)
    ]


class PromptVariable(BaseModel):
    name: str = Field(pattern=r"^[A-Za-z][A-Za-z0-9_]{0,31}$")
    value: str = Field(min_length=1, max_length=500, pattern=r"\S")


class AgentAppearance(BaseModel):
    model_config = ConfigDict(extra="forbid")

    avatar_key: str | None = Field(
        default=None,
        pattern=r"^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$",
        exclude_if=lambda v: v is None,
    )
    primary_color: str | None = Field(
        default=None, pattern=r"^#[a-fA-F0-9]{6}$", exclude_if=lambda v: v is None
    )
    welcome_message: Annotated[
        str, StringConstraints(strip_whitespace=True, max_length=200)
    ] = Field(default="", exclude_if=lambda v: not v)
    hide_branding: bool = Field(default=False, strict=True, exclude_if=lambda v: not v)


class AgentChatConfig(BaseModel):
    # Empty settings must not change the hashes of old publications.
    appearance: AgentAppearance | None = Field(
        default=None, exclude_if=lambda v: v is None or not v.model_dump()
    )
    quick_tasks: list[QuickTask] = Field(
        default_factory=list, max_length=4, exclude_if=lambda v: not v
    )
    prologue: str = Field(default="", max_length=1000)
    tts_type: Literal["NONE", "BROWSER"] = "BROWSER"
    # Keep the default out of serialized legacy profiles so adding this
    # optional browser capability does not rewrite every existing snapshot.
    stt_type: Literal["NONE", "BROWSER", "RECORDING"] = Field(
        default="NONE",
        exclude_if=lambda value: value == "NONE",
    )
    file_upload: bool = False
    file_upload_setting: AgentFileUploadSetting = Field(
        default_factory=AgentFileUploadSetting
    )
    user_input_title: str = Field(default="", max_length=120)


class AgentInteractionConfig(AgentChatConfig):
    stt_model_id: str | None = Field(
        default=None, min_length=1, max_length=36, exclude_if=lambda v: v is None
    )
    # Omit defaults to preserve the hashes of existing immutable publications.
    temperature: float | None = Field(
        default=None, ge=0, le=1, strict=True, exclude_if=lambda v: v is None
    )
    max_tokens: int | None = Field(
        default=None, ge=1, le=131072, strict=True, exclude_if=lambda v: v is None
    )
    reasoning_effort: Literal["low", "medium", "high"] | None = Field(
        default=None, exclude_if=lambda v: v is None
    )
    subagent_model_id: str | None = Field(
        default=None, min_length=1, max_length=36, exclude_if=lambda v: v is None
    )
    behavior_rules: str = Field(default="", max_length=2000, exclude_if=lambda v: not v)
    variables: list[PromptVariable] = Field(
        default_factory=list, max_length=12, exclude_if=lambda v: not v
    )

    @classmethod
    def from_saved(cls, value: object) -> "AgentInteractionConfig":
        # Only old snapshots and portable drafts can contain a retired binding.
        # Normal create/update requests still reject unsupported speech types.
        if isinstance(value, dict) and value.get("stt_type") == "REALTIME":
            value = {k: v for k, v in value.items() if k not in {"stt_type", "stt_model_id"}}
        return cls.model_validate(value)

    @field_validator("variables")
    @classmethod
    def unique_variables(cls, variables: list[PromptVariable]) -> list[PromptVariable]:
        names = {v.name for v in variables}
        if len(names) != len(variables) or names & {
            "current_time",
            "username",
            "workspace",
        }:
            raise ValueError("Duplicate or reserved variable name.")
        return variables


def validate_agent_interaction_config(
    value: AgentInteractionConfig,
    app_type: AppType,
) -> AgentInteractionConfig:
    uses_model = value.stt_type == "RECORDING"
    if uses_model != bool(value.stt_model_id) or (uses_model and app_type != "agent"):
        raise ValueError("Select a speech recognition model for recording.")
    if app_type == "agent":
        value.tts_type = "NONE"
        if value.stt_type == "BROWSER":
            value.stt_type = "NONE"
    if app_type != "agent" and (
        (value.appearance is not None and value.appearance.model_dump())
        or value.quick_tasks
        or value.model_dump(exclude=set(AgentChatConfig.model_fields))
    ):
        raise ValueError("Advanced settings require an Agent.")
    if any(
        item not in {"document", "image"}
        for item in value.file_upload_setting.file_upload_type
    ):
        raise ValueError(f"{app_type.title()} attachments support documents and images only.")
    return value


class AgentIntegration(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: IntegrationProvider
    operations: list[Annotated[str, StringConstraints(min_length=1, max_length=128)]] = Field(
        min_length=1, max_length=512
    )


class AgentIntegrationSelection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: IntegrationProvider
    operation: str | None = Field(default=None, min_length=1, max_length=128)


class AgentResponse(BaseModel):
    id: str
    workspace_id: str
    name: str
    folder_id: str | None = None
    app_type: AppType
    description: str
    interaction_config: AgentInteractionConfig = Field(
        default_factory=AgentInteractionConfig
    )
    instructions: str
    model_id: str
    image_model_id: str | None = None
    knowledge_base_ids: list[str]
    tools: list[ToolRefSchema] = Field(default_factory=list)
    integrations: list[AgentIntegration] = Field(default_factory=list)
    tool_group_count: int = Field(default=0, ge=0)
    is_personal_mailbox: bool = Field(default=False, exclude_if=lambda value: not value)
    skills: list[AgentSkillRefSchema] = Field(default_factory=list)
    mcp_tools: list[AgentMcpToolRef] = Field(default_factory=list, deprecated=True)
    status: str
    published: bool
    publication_scope: PublicationScope = "workspace"
    current_published_version_id: str | None = None
    has_published_integrations: bool = Field(default=False, exclude_if=lambda value: not value)
    has_unpublished_changes: bool
    published_by_user_id: str | None
    published_at: AppDateTime | None
    created_by_user_id: str
    created_by_name: str | None = None
    created_by_username: str | None = None
    can_edit: bool
    created_at: AppDateTime
    updated_at: AppDateTime


class AgentCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    app_type: AppType = "agent"
    description: str = Field(default="", max_length=500)
    interaction_config: AgentInteractionConfig = Field(
        default_factory=AgentInteractionConfig
    )
    instructions: str = Field(default="", max_length=8000)
    model_id: str = Field(min_length=1, max_length=36)
    image_model_id: str | None = Field(default=None, min_length=1, max_length=36)
    knowledge_base_ids: list[str] = Field(default_factory=list)
    tools: list[ToolRefSchema] = Field(default_factory=list)
    integrations: list[AgentIntegration] = Field(
        default_factory=list, max_length=6, exclude_if=lambda value: not value
    )
    skills: list[AgentSkillRefSchema] = Field(default_factory=list, max_length=4)
    mcp_tools: list[AgentMcpToolRef] = Field(
        default_factory=list,
        deprecated=True,
    )

    @model_validator(mode="after")
    def validate_interaction_config(self) -> "AgentCreateRequest":
        validate_agent_interaction_config(self.interaction_config, self.app_type)
        if (
            self.interaction_config.appearance
            and self.interaction_config.appearance.avatar_key
        ):
            raise ValueError("Upload the avatar after creating the Agent.")
        if "tools" in self.model_fields_set and "mcp_tools" in self.model_fields_set:
            raise ValueError("Use tools or legacy mcp_tools, not both.")
        return self


class AgentUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    app_type: AppType | None = None
    description: str | None = Field(default=None, max_length=500)
    interaction_config: AgentInteractionConfig | None = None
    instructions: str | None = Field(default=None, max_length=8000)
    model_id: str | None = Field(default=None, min_length=1, max_length=36)
    image_model_id: str | None = Field(default=None, min_length=1, max_length=36)
    knowledge_base_ids: list[str] | None = Field(default=None)
    integrations: list[AgentIntegration] | None = Field(default=None, max_length=6)
    tools: list[ToolRefSchema] | None = Field(default=None)
    mcp_tools: list[AgentMcpToolRef] | None = Field(
        default=None,
        deprecated=True,
    )
    skills: list[AgentSkillRefSchema] | None = Field(default=None, max_length=4)
    status: str | None = Field(default=None, min_length=1, max_length=20)
    published: bool | None = None
    publication_scope: PublicationScope | None = None

    @model_validator(mode="after")
    def validate_tool_fields(self) -> "AgentUpdateRequest":
        if self.publication_scope is not None and self.published is not True:
            raise ValueError("Publication scope requires publishing the agent.")
        if self.tools is not None and self.mcp_tools is not None:
            raise ValueError("Use tools or legacy mcp_tools, not both.")
        return self


class AgentInstructionsGenerateRequest(BaseModel):
    purpose: Literal["instructions", "quick_tasks"] = "instructions"
    model_id: str = Field(min_length=1, max_length=36)
    content: str = Field(min_length=1, max_length=8000)

    @field_validator("content")
    @classmethod
    def validate_content(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("System prompt content is required.")
        return value


class AgentInstructionsGenerateResponse(BaseModel):
    instructions: str = Field(min_length=1, max_length=8000)


class AgentPermissionResponse(BaseModel):
    user: UserResponse
    permission: Literal["view"]


class AgentPermissionUpsertRequest(BaseModel):
    permission: Literal["view"]


AgentApprovalMode = Literal["always_ask", "ask_risky", "full_access"]


class ExternalAgentRunCreateRequest(BaseModel):
    request_id: str | None = Field(
        default=None, min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$"
    )
    goal: str = Field(min_length=1, max_length=4000)
    conversation_id: str | None = Field(default=None, min_length=1, max_length=36)


ConversationId = Annotated[str, StringConstraints(min_length=1, max_length=36)]


class _ChatRunCreateRequest(ExternalAgentRunCreateRequest):
    knowledge_base_ids: list[Annotated[str, StringConstraints(min_length=1, max_length=36)]] | None = None
    conversation_references: list[ConversationId] = Field(default_factory=list, max_length=3)

    @field_validator("knowledge_base_ids", "conversation_references")
    @classmethod
    def distinct_chat_ids(cls, value: list[str] | None) -> list[str] | None:
        if value and len(value) != len(set(value)):
            raise ValueError("Chat selections must be distinct.")
        return value

    goal: str = Field(max_length=4000)
    integration: AgentIntegrationSelection | None = None
    use_memory: bool = True
    file_ids: list[str] = Field(default_factory=list)
    approval_mode: AgentApprovalMode = "always_ask"

    @model_validator(mode="after")
    def validate_message(self) -> "_ChatRunCreateRequest":
        if not self.goal.strip() and not self.file_ids:
            raise ValueError("Enter a message or paste text.")
        return self


class AgentRunCreateRequest(_ChatRunCreateRequest):
    preview: bool = Field(
        default=False,
        description="Deprecated compatibility field; runs are always durable.",
    )


class AgentRunRegenerateRequest(BaseModel):
    request_id: str | None = Field(
        default=None, min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$"
    )
    goal: str | None = Field(default=None, min_length=1, max_length=4000)


class AgentQuestionPrompt(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    question: str = Field(min_length=1, max_length=500)
    options: list[Annotated[str, StringConstraints(min_length=1, max_length=120)]] = Field(
        default_factory=list, max_length=6
    )

    @field_validator("options")
    @classmethod
    def unique_options(cls, value: list[str]) -> list[str]:
        if len(value) != len(set(value)):
            raise ValueError("Question options must be distinct.")
        return value


class IntegrationPrompt(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: IntegrationProvider


class AgentQuestion(AgentQuestionPrompt):
    operations: list[str] | None = Field(default=None, exclude_if=lambda value: value is None)
    workspace_id: str | None = Field(default=None, exclude_if=lambda value: value is None)
    consumer_id: str | None = Field(default=None, exclude_if=lambda value: value is None)
    integration: IntegrationProvider | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    id: str
    turn: int | None = Field(default=None, ge=1, exclude_if=lambda value: value is None)
    answer: str | None = None


class AgentQuestionAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    connection_generation: int | None = Field(default=None, ge=0, strict=True)
    question_id: str = Field(min_length=1, max_length=36)
    answer: str = Field(min_length=1, max_length=4000)


class AgentSessionInputRequest(BaseModel):
    input_id: str = Field(min_length=1, max_length=64)
    mode: Literal["follow_up"] = "follow_up"
    content: str = Field(min_length=1, max_length=4000)

    @field_validator("content", "input_id")
    @classmethod
    def require_nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Session input must not be blank.")
        return value


class AgentSessionInputResponse(AgentSessionInputRequest):
    sequence: int
    run_id: str
    status: Literal["queued", "applied"] = "queued"
    previous_answer: str | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    previous_answer_turn: int | None = Field(
        default=None, ge=0, exclude_if=lambda value: value is None
    )


class RunFeedbackRequest(BaseModel):
    value: Literal["positive", "negative"] | None = None


class PublicAgentRunCreateRequest(_ChatRunCreateRequest):
    from_suggestion: bool = False


class AgentApiDocumentationResponse(BaseModel):
    agent_id: str
    agent_name: str
    base_path: str


class AgentPlanStepResponse(BaseModel):
    number: int
    title: str
    description: str
    status: Literal["pending", "completed", "failed"]


class AgentRunEventResponse(BaseModel):
    sequence: int | None = Field(default=None, exclude_if=lambda value: value is None)
    live_sequence: str | None = Field(default=None, exclude_if=lambda value: value is None)
    stream_epoch: str | None = Field(default=None, exclude_if=lambda value: value is None)
    type: Literal["thought", "tool", "environment", "compaction"] = "tool"
    turn: int
    tool_name: str
    status: Literal["running", "succeeded", "failed"]
    summary: str
    call_id: str = ""
    tool_label: str = ""
    tool_kind: Literal["knowledge", "builtin", "python", "mcp", "integration", "unknown"] = (
        "unknown"
    )
    server_name: str = ""
    input: dict[str, Any] = Field(default_factory=dict)
    output: Any = None
    duration_ms: int = 0
    reasoning: str = ""
    created_at: AppDateTime | None = Field(
        default=None, exclude_if=lambda value: value is None
    )


class AgentRunAttachmentResponse(BaseModel):
    filename: str
    content_type: str
    size_bytes: int
    category: Literal["document", "image"]


class AgentRunSourceResponse(BaseModel):
    source_ref: str
    knowledge_base: str
    document: str
    parent_title: str = ""
    section_path: list[str] = Field(default_factory=list, max_length=12)
    chunk_index: int | None = Field(default=None, ge=0)
    content: str


class RunWaitingResponse(BaseModel):
    reason: Literal["worker", "run_capacity", "model_capacity", "model_rate_limit"]
    since: AppDateTime | None = None
    deadline_at: AppDateTime | None = None


class ChatKnowledgeBase(BaseModel):
    id: str
    name: str


class ChatConversationReference(BaseModel):
    conversation_id: str
    title: str


class _ChatRunDetails(BaseModel):
    knowledge_scope: list[ChatKnowledgeBase] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    conversation_references: list[ChatConversationReference] = Field(
        default_factory=list, exclude_if=lambda value: not value
    )
    used_skills: list[str] = Field(default_factory=list, exclude_if=lambda value: not value)


class AgentRunResponse(_ChatRunDetails):
    id: str
    workspace_id: str
    agent_id: str
    requested_by_user_id: str | None
    conversation_id: str
    regenerated_from_run_id: str | None = None
    goal: str
    questions: list[AgentQuestion] = Field(
        default_factory=list, exclude_if=lambda value: not value
    )
    session_inputs: list[AgentSessionInputResponse] = Field(
        default_factory=list, exclude_if=lambda value: not value
    )
    attachments: list[AgentRunAttachmentResponse] = Field(default_factory=list)
    approval_mode: AgentApprovalMode = "always_ask"
    model_id: str
    model_name: str
    status: str
    waiting: RunWaitingResponse | None = Field(default=None, exclude_if=lambda value: value is None)
    plan: list[AgentPlanStepResponse] = Field(default_factory=list, deprecated=True)
    events: list[AgentRunEventResponse]
    result: str
    suggested_questions: list[str] = Field(
        default_factory=list, max_length=3, exclude_if=lambda value: not value
    )
    sources: list[AgentRunSourceResponse] = Field(
        default_factory=list,
        exclude_if=lambda value: not value,
    )
    model_usage: dict[str, Any] = Field(default_factory=dict)
    execution_manifest: dict[str, Any] = Field(default_factory=dict)
    grounding_status: str = Field(default="not_started", deprecated=True)
    grounding_meta: dict[str, Any] = Field(default_factory=dict, deprecated=True)
    feedback: Literal["positive", "negative"] | None = None
    feedback_updated_at: AppDateTime | None = None
    last_error: str | None
    planned_at: AppDateTime | None
    started_at: AppDateTime | None
    finished_at: AppDateTime | None
    created_at: AppDateTime
    updated_at: AppDateTime
    trace_id: str = ""


class AgentToolCallResponse(BaseModel):
    call_id: str
    turn: int
    tool_name: str
    tool_kind: Literal["knowledge", "builtin", "python", "mcp", "integration", "unknown"]
    server_name: str
    arguments: dict[str, Any]
    status: Literal[
        "pending",
        "awaiting_approval",
        "approved",
        "running",
        "succeeded",
        "failed",
        "rejected",
        "uncertain",
    ]
    approval_required: bool
    last_error: str | None
    approved_at: AppDateTime | None
    started_at: AppDateTime | None
    finished_at: AppDateTime | None


class AgentApiCredentialCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)


class AgentApiCredentialResponse(BaseModel):
    id: str
    workspace_id: str
    agent_id: str
    name: str
    hint: str
    created_by_user_id: str
    last_used_at: AppDateTime | None
    revoked_at: AppDateTime | None
    created_at: AppDateTime


class AgentApiCredentialListResponse(BaseModel):
    items: list[AgentApiCredentialResponse]


class AgentApiCredentialCreateResponse(BaseModel):
    credential: AgentApiCredentialResponse
    token: str


class PublicAgentProfileResponse(BaseModel):
    avatar_data: str | None = Field(default=None, exclude_if=lambda v: v is None)
    id: str
    name: str
    description: str
    model_name: str | None = Field(default=None, exclude_if=lambda v: v is None)
    interaction_config: AgentChatConfig = Field(default_factory=AgentChatConfig)
    workspace_id: str | None = Field(default=None, exclude_if=lambda v: v is None)
    integrations: list[AgentIntegration] = Field(default_factory=list, exclude_if=lambda v: not v)


class AgentAvatarResponse(BaseModel):
    avatar_key: str
    avatar_data: str


class AgentUploadResponse(BaseModel):
    id: str
    filename: str
    content_type: str
    size_bytes: int
    category: FileUploadType


class ExternalAgentKnowledgeHitResponse(BaseModel):
    knowledge_base: str = ""
    document: str = ""
    content: str = ""


class ExternalAgentProgressEventResponse(BaseModel):
    sequence: int | None = Field(default=None, exclude_if=lambda value: value is None)
    live_sequence: str | None = Field(default=None, exclude_if=lambda value: value is None)
    stream_epoch: str | None = Field(default=None, exclude_if=lambda value: value is None)
    id: str
    type: Literal["analysis", "knowledge", "tool", "answer", "environment", "compaction"]
    status: Literal["running", "succeeded", "failed"]
    stage: Literal[
        "analyzing",
        "reviewing",
        "completed",
        "preparing",
        "waiting_resources",
        "running",
        "succeeded",
        "failed",
    ]
    turn: int
    count: int | None = None
    reasoning: str = ""
    tool_name: str = ""
    tool_label: str = ""
    tool_kind: Literal["knowledge", "builtin", "mcp", "integration", "unknown"] = "unknown"
    server_name: str = ""
    input: dict[str, Any] = Field(default_factory=dict)
    output: Any = None
    input_truncated: bool = False
    hits: list[ExternalAgentKnowledgeHitResponse] = Field(default_factory=list)
    created_at: AppDateTime | None = Field(
        default=None, exclude_if=lambda value: value is None
    )


class ExternalAgentRunResponse(_ChatRunDetails):
    id: str
    conversation_id: str
    regenerated_from_run_id: str | None = None
    question: str
    questions: list[AgentQuestion] = Field(
        default_factory=list, exclude_if=lambda value: not value
    )
    session_inputs: list[AgentSessionInputResponse] = Field(
        default_factory=list, exclude_if=lambda value: not value
    )
    attachments: list[AgentRunAttachmentResponse] = Field(default_factory=list)
    approval_mode: AgentApprovalMode = "always_ask"
    status: str
    waiting: RunWaitingResponse | None = Field(default=None, exclude_if=lambda value: value is None)
    result: str
    suggested_questions: list[str] = Field(
        default_factory=list, max_length=3, exclude_if=lambda value: not value
    )
    sources: list[AgentRunSourceResponse] = Field(
        default_factory=list,
        exclude_if=lambda value: not value,
    )
    error: str | None
    progress: list[ExternalAgentProgressEventResponse]
    created_at: AppDateTime
    started_at: AppDateTime | None
    finished_at: AppDateTime | None
    updated_at: AppDateTime
    feedback: Literal["positive", "negative"] | None = None
    feedback_updated_at: AppDateTime | None = None


class ExternalAgentRunListResponse(BaseModel):
    items: list[ExternalAgentRunResponse]
    total: int
    offset: int
    limit: int


class PublicAgentConversationResponse(ChatConversationMetadata):
    conversation_id: str
    project_id: str | None = Field(default=None, exclude_if=lambda value: value is None)
    question: str
    status: str
    result: str
    run_count: int
    created_at: AppDateTime
    updated_at: AppDateTime


class PublicAgentConversationListResponse(BaseModel):
    items: list[PublicAgentConversationResponse]


class AgentLogResponse(BaseModel):
    id: str
    conversation_id: str
    access_source: Literal["console", "public", "api", "automation"]
    consumer_id: str
    display_name: str
    requested_by_user_id: str | None
    execution_user_id: str
    question: str
    status: str
    result: str
    last_error: str | None
    model_usage: dict[str, Any] = Field(default_factory=dict)
    feedback: Literal["positive", "negative"] | None = None
    feedback_updated_at: AppDateTime | None = None
    created_at: AppDateTime
    started_at: AppDateTime | None
    finished_at: AppDateTime | None
    updated_at: AppDateTime


class AgentLogListResponse(BaseModel):
    items: list[AgentLogResponse]
    total: int
    offset: int
    limit: int


class AgentConversationUserResponse(BaseModel):
    consumer_id: str
    access_source: Literal["console", "public", "api", "automation"]
    display_name: str
    first_seen_at: AppDateTime
    last_seen_at: AppDateTime
    conversation_count: int
    run_count: int


class AgentConversationUserListResponse(BaseModel):
    items: list[AgentConversationUserResponse]
    total: int
    offset: int
    limit: int


class AgentMonitoringValues(BaseModel):
    active_users: int
    conversations: int
    runs: int
    succeeded: int
    failed: int
    total_tokens: int


class AgentMonitoringDailyResponse(AgentMonitoringValues):
    date: date


class AgentMonitoringResponse(BaseModel):
    days: Literal[7, 30, 90]
    summary: AgentMonitoringValues
    daily: list[AgentMonitoringDailyResponse]


class AgentPublicationVersionResponse(BaseModel):
    id: str
    agent_id: str
    version_number: int
    published_by_user_id: str
    created_at: AppDateTime


class AgentPublicationVersionListResponse(BaseModel):
    items: list[AgentPublicationVersionResponse]
