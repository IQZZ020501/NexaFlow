"""Structured iteration regions and explicit failure handling on the workflow DAG."""

from dataclasses import dataclass, field

from app.schemas.workflows.contracts import FailurePolicy, LlmNodeConfig, WorkflowNode


class WorkflowValidationError(ValueError):
    pass


class NodeFailure(RuntimeError):
    """An operational failure eligible for a node policy, never a control signal."""

    def __init__(
        self, message: str, *, transient: bool = False, status: int | None = None
    ):
        super().__init__(message)
        self.transient = transient
        self.status = status


def failure_policy(node: WorkflowNode) -> FailurePolicy:
    if node.data.type not in {"http", "llm", "knowledge", "reranker-node"}:
        if node.data.config.get("retry_count") or node.data.config.get("error_branch"):
            raise WorkflowValidationError(
                f"Node {node.id} does not support failure handling."
            )
        return FailurePolicy()
    policy = FailurePolicy.model_validate(node.data.config)
    if (
        (policy.retry_count or policy.error_branch)
        and not repeatable(node)
        and node.data.type != "http"
    ):
        raise WorkflowValidationError(
            f"Node {node.id} cannot retry or route tool failures."
        )
    return policy


def repeatable(node: WorkflowNode) -> bool:
    if node.data.type == "llm":
        config = LlmNodeConfig.model_validate(node.data.config)
        return not (
            config.tools
            or config.skills
            or config.mcp_enable
            or config.capability_tools
        )
    if node.data.type == "http":
        return node.data.config.get("method", "GET") == "GET"
    return node.data.type not in {
        "agent",
        "tool",
        "mcp",
        "form-node",
        "iteration",
        "end",
    }


@dataclass
class Iterations:
    # A region includes its start and body. Only the matching end exports values.
    owner: dict[str, str] = field(default_factory=dict)
    ends: dict[str, str] = field(default_factory=dict)

    def add(self, node: WorkflowNode, parents: list[str]) -> None:
        regions = {self.owner.get(parent) for parent in parents}
        if len(regions) > 1:
            raise WorkflowValidationError(
                f"Node {node.id} crosses an iteration boundary."
            )
        region = next(iter(regions), None)
        if node.data.type == "iteration-end":
            if region is None or region in self.ends.values():
                raise WorkflowValidationError(
                    f"Node {node.id} needs a unique iteration start."
                )
            self.ends[node.id] = region
        elif region is not None:
            if not repeatable(node):
                raise WorkflowValidationError(
                    f"Node {node.id} cannot execute inside an iteration."
                )
            self.owner[node.id] = region
        elif node.data.type == "iteration":
            self.owner[node.id] = node.id

    def validate_reference(self, node_id: str, reference: str) -> None:
        region = self.owner.get(reference)
        if region and region != self.owner.get(node_id, self.ends.get(node_id)):
            raise WorkflowValidationError(
                f"Node {node_id} must use the iteration end output."
            )
