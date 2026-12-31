"""Pure selection and validation of source-backed personalization data."""

import json
import re
from datetime import UTC, datetime

CATEGORIES = {"preference", "background", "goal", "project"}
TASK_CATEGORIES = {"progress", "experience", "episode"}
MAX_MEMORIES = 100
MEMORY_REQUEST = re.compile(
    r"记住|記住|记得|記得|忘记|忘記|不要再记|不要再記|\bremember\b|\bforget\b|\bkeep in mind\b",
    re.I,
)
SENSITIVE = re.compile(
    r"password|api[_ -]?key|access[_ -]?token|private[_ -]?key|密码|密碼|私钥|私鑰|身份证|身分證|银行卡|銀行卡|sk-[A-Za-z0-9]{12,}|-----BEGIN"
    r"|bearer\s+\S+|/api/v1/artifacts/|[?&](?:token|signature|key)=|data:\S+;base64,",
    re.I,
)
CONTINUE_PROJECT = re.compile(
    r"继续|繼續|接着|接著|下一步|进度|進度|做到哪|上次到|接下来|接下來"
    r"|\b(?:continue|resume|pick up|next steps?|progress|left off)\b",
    re.I,
)
PAST_TASK = re.compile(
    r"上次|之前做|历史任务|歷史任務|\b(?:last time|previous task|last task)\b",
    re.I,
)


def timestamp(value: datetime) -> float:
    return value.replace(tzinfo=value.tzinfo or UTC).timestamp()


def terms(text: str) -> set[str]:
    lowered = text.casefold()
    words = set(re.findall(r"[a-z0-9_]{2,}", lowered))
    for phrase in re.findall(r"[\u3400-\u9fff]+", lowered):
        words.update(phrase[index : index + 2] for index in range(len(phrase) - 1))
    return words


def visible_memories(items, project_id, now, *, agent_id, access_source):
    """Apply the same boundary to model recall and background extraction."""
    for item in items:
        if item.category in TASK_CATEGORIES:
            if (
                not agent_id
                or not access_source
                or (item.agent_id, item.access_source, item.project_id)
                != (agent_id, access_source, project_id)
            ):
                continue
        elif item.project_id and item.project_id != project_id:
            continue
        if item.expires_at is not None and timestamp(item.expires_at) <= timestamp(now):
            continue
        yield item


def select_memories(
    items, query: str, project_id: str, now: datetime, *, agent_id="", access_source=""
):
    query_terms = terms(query)
    resume = bool(project_id and CONTINUE_PROJECT.search(query))
    recall = bool(PAST_TASK.search(query))
    ranked = []
    for item in visible_memories(
        items, project_id, now, agent_id=agent_id, access_source=access_source
    ):
        overlap = len(query_terms & terms(f"{item.key} {item.content} {item.recall_terms}"))
        resume_progress = resume and item.category == "progress"
        recall_episode = recall and item.category == "episode"
        preference = item.category == "preference"
        if not (resume_progress or recall_episode or preference or overlap):
            continue
        rank = (
            resume_progress, recall_episode, preference, overlap, timestamp(item.source_created_at)
        )
        ranked.append((rank, item))
    ranked.sort(key=lambda pair: pair[0], reverse=True)
    selected, chars = [], 0
    included = set()
    for _, item in ranked:
        if len(selected) == 8:
            break
        # A generic follow-up should not replay a series of obsolete tasks.
        if item.category in {"episode", "progress"} and item.category in included:
            continue
        if chars + len(item.content) > 2400:
            continue
        included.add(item.category)
        selected.append(
            {
                "category": item.category,
                "key": item.key,
                "content": item.content,
                "project_id": item.project_id,
                **(
                    {"recorded_at": datetime.fromtimestamp(
                        timestamp(item.source_created_at), UTC
                    ).isoformat()}
                    if item.category in TASK_CATEGORIES else {}
                ),
            }
        )
        chars += len(item.content)
    return selected


def _recall_terms(value):
    if not isinstance(value, list):
        return ""
    return " ".join(
        word.strip() for word in value[:6]
        if isinstance(word, str) and 2 <= len(word.strip()) <= 32
        and not SENSITIVE.search(word) and re.fullmatch(r"[\w .+#-]+", word)
    )


def extracted_values(text: str) -> list:
    if not isinstance(text, str):
        return []
    text = text.strip()
    fenced = re.fullmatch(r"```(?:json)?[^\S\n]*\n(.*?)\n```", text, re.I | re.S)
    if fenced:
        text = fenced.group(1)
    try:
        values = json.loads(text)
    except ValueError:
        return []
    return values[:8] if isinstance(values, list) else []


def parse_candidates(
    text: str, sources: list[str], *, automatic: bool, project_id: str, task=None
):
    """User facts need user quotes. Task observations need separate answer evidence."""
    result = []
    for value in extracted_values(text):
        if not isinstance(value, dict):
            continue
        quote = value.get("quote")
        key, content = value.get("key"), value.get("content")
        category, action = value.get("category"), value.get("action")
        scope = value.get("scope")
        if (
            not isinstance(category, str)
            or category not in CATEGORIES | TASK_CATEGORIES
            or not isinstance(action, str)
            or action not in {"upsert", "delete"}
            or not isinstance(quote, str)
            or not 3 <= len(quote.strip()) <= len(quote) <= 600
        ):
            continue
        if not isinstance(key, str) or not 1 <= len(key.strip().casefold()) <= 80:
            continue
        if not isinstance(content, str) or not 1 <= len(content.strip()) <= 600:
            continue
        fields = key + " " + content + " " + quote
        if SENSITIVE.search(fields) or "\0" in fields:
            continue
        if category in TASK_CATEGORIES:
            if (
                scope != "task" or action != "upsert" or not automatic or not task
                or not sources or len(quote.strip()) < 6 or quote not in task["answer"]
                or (category == "experience" and not task["tools"])
                or (category == "progress" and not project_id)
                or any(item["category"] == category for item in result)
            ):
                continue
            explicit = False
            scoped = True
        else:
            if not isinstance(scope, str) or scope not in {"user", "project"}:
                continue
            source_index = value.get("source_index")
            if type(source_index) is not int or not 0 <= source_index < len(sources):
                continue
            source = sources[source_index]
            explicit = bool(MEMORY_REQUEST.search(source))
            if quote not in source or (not explicit and (not automatic or action == "delete")):
                continue
            scoped = scope == "project" or category == "project"
            if scoped and not project_id:
                continue
        result.append(
            {
                "action": action,
                "key": key.strip().casefold(),
                "content": content.strip(),
                "category": category,
                "source_quote": quote,
                "project_id": project_id if scoped else "",
                "origin": "explicit" if explicit else "automatic",
                "recall_terms": _recall_terms(value.get("recall_terms"))
                if category in TASK_CATEGORIES else "",
            }
        )
    return result
