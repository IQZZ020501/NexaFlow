"""One personal iLink bot routes to just one published Agent."""

import hashlib


def receive(state: dict, response: dict) -> None:
    """Commit this batch, its deduplication keys and its cursor together."""
    messages = response.get("msgs", [])
    cursor = response.get("get_updates_buf", state.get("cursor", ""))
    if not isinstance(messages, list) or not isinstance(cursor, str):
        raise ValueError("Invalid iLink updates")
    seen = state.get("seen", [])
    inbox = []
    for msg in messages:
        if not isinstance(msg, dict) or (
            msg.get("message_type") != 1
            or msg.get("group_id")
            or not isinstance(msg.get("create_time_ms"), int)
            or msg["create_time_ms"] < state["since"]
            or msg.get("from_user_id") != state["owner"]
            or msg.get("to_user_id") not in (None, "", state["bot"])
            or not isinstance(msg.get("context_token"), str)
            or not msg["context_token"]
            or not isinstance(msg.get("item_list"), list)
        ):
            continue
        mid = msg.get("message_id") or msg.get("client_id")
        if not isinstance(mid, (str, int)) or not mid:
            continue
        key = hashlib.sha256(f"{state['bot']}:{mid}".encode()).hexdigest()
        if key in seen:
            continue
        seen.append(key)
        inbox.append(
            {"id": key, "context": msg["context_token"], "items": msg["item_list"]}
        )
    state.update(inbox=inbox, seen=seen[-512:], cursor=cursor)


def message_content(items: list) -> tuple[str, list[dict]]:
    texts = []
    files = []
    for item in items:
        if not isinstance(item, dict):
            raise ValueError
        kind = item.get("type")
        if kind in (2, 4):
            files.append(item)
        elif kind in (1, 3):
            data = item.get("text_item" if kind == 1 else "voice_item")
            if not isinstance(data, dict) or not isinstance(data.get("text"), str):
                raise ValueError
            texts.append(data["text"])
        else:
            raise ValueError
    goal = "\n".join(texts).strip()
    if not goal and files:
        goal = "Please review the attached files and briefly summarize them in Chinese."
    if not goal or len(goal) > 4000 or len(files) > 8:
        raise ValueError
    return goal, files
