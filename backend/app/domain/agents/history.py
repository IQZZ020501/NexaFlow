"""Conversation history shared by console and published chat."""

from app.entities.runs import AgentRun


def is_interactive_chat(run: AgentRun) -> bool:
    return (
        run.access_source in {"console", "public"}
        and run.depth == 0
        and not run.parent_run_id
        and not run.application_snapshot.get("feishu_chat_id")
        and not run.application_snapshot.get("weixin_channel_id")
    )
