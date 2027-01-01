"""A later turn can quote private data from an earlier publication in the same chat."""

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import aliased

from app.domain.agents.models import AgentRun, AgentRunSnapshot
from app.domain.tools.models import ToolInvocation


def private_conversation():
    turn = aliased(AgentRun)
    snapshot = aliased(AgentRunSnapshot)
    resources = snapshot.application_snapshot["resources"]
    # Older versions kept account-specific tools only in the invocation ledger
    # or checkpoint. Include those calls even after an Agent removes the tool.
    called_integration = (
        select(ToolInvocation.id)
        .where(
            ToolInvocation.run_id == turn.id,
            ToolInvocation.policy_snapshot["tool_snapshot"]["kind"].as_string()
            == "integration",
        )
        .exists()
    )
    return (
        select(turn.id)
        .join(snapshot, snapshot.run_id == turn.id)
        .where(
            turn.workspace_id == AgentRun.workspace_id,
            turn.agent_id == AgentRun.agent_id,
            turn.access_source == AgentRun.access_source,
            turn.consumer_id == AgentRun.consumer_id,
            turn.conversation_id == AgentRun.conversation_id,
            or_(
                snapshot.application_snapshot["conversation_references"].as_string().is_not(None),
                snapshot.application_snapshot["feishu_chat_id"].as_string().is_not(None),
                snapshot.application_snapshot["weixin_channel_id"].as_string().is_not(None),
                resources["publication_scope"].as_string() == "private",
                resources["personal_mailbox"].as_boolean().is_(True),
                resources["integrations"].as_string().is_not(None),
                and_(
                    turn.access_source == "public",
                    snapshot.application_snapshot["interactive_tools"]["integrations"]
                    .as_string()
                    .is_not(None),
                ),
                called_integration,
            ),
        )
        .correlate(AgentRun)
        .exists()
    )
