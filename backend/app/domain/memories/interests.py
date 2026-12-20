"""Evidence rules for personal interests, independent from Agent recall."""

import re
from dataclasses import dataclass
from datetime import timedelta

from app.domain.memories.services import SENSITIVE, extracted_values

MAX_INTERESTS = 100
OBSERVATION_WINDOW = timedelta(days=30)
MIN_CONVERSATIONS = 3
_PRIVATE = re.compile(r"https?://|[\w.+-]@[\w.-]|\d{7}|\x00|[\ud800-\udfff]", re.I)
_EXCLUDED_CONTEXT = re.compile(
    r"不再|不想|不感[兴興]趣|不[关關]注|不要|忘[记記]|取消[关關]注|不是|[并並]非|"
    r"如果|假[设設如]|例如|比如|示例|是什[么麼]意思|翻[译譯]|"
    r"[“”‘’「」『』\"\x60]|\b(?:never|not|don't|forget|unfollow|stop|if|example|suppose|translate)\b",
    re.I,
)


def topic_key(topic: str) -> str:
    return " ".join(topic.split()).casefold()


def private_text(text: str) -> bool:
    return bool(SENSITIVE.search(text) or _PRIVATE.search(text))


def unique_keywords(words: list[str]) -> list[str]:
    result = {}
    for word in words:
        result.setdefault(topic_key(word), word.strip())
    return list(result.values())


@dataclass(frozen=True)
class InterestSignal:
    topic: str
    keywords: list[str]
    quote: str
    explicit: bool


def _explicit_interest(source: str, quote: str, topic: str) -> bool:
    """Validate the full context even if the model truncated a quote."""
    start = source.index(quote)
    before = source[:start].rstrip()
    if before and before[-1] not in "。.!！?？,，":
        return False
    clause = re.split(r"[。.!！,，]", source[start:], maxsplit=1)[0].rstrip()
    if clause.endswith(("吗", "嗎", "么", "麼", "呢", "？", "?")):
        return False
    if topic[-1].isascii() and re.search(re.escape(topic) + r"[a-z0-9_]", clause, re.I):
        return False
    name = re.escape(topic)
    return bool(
        re.match(
            rf"我(?:想|希望)?(?:一直|[长長]期|持[续續]|正在|最近|很)?[关關]注\s*{name}"
            rf"|我(?:一直|最近)?[对對]\s*{name}\s*(?:很|非常|一直|比[较較])?感[兴興]趣"
            rf"|(?:以后|以後).*?{name}.*?更新.*?(?:告[诉訴]我|通知我)"
            rf"|\bI(?:'m| am) (?:very )?interested in {name}"
            rf"|\bI (?:regularly )?follow {name}",
            quote.strip(),
            re.I,
        )
    )


def interest_signals(text: str, sources: list[str]) -> list[InterestSignal]:
    signals = {}
    for value in extracted_values(text):
        if not isinstance(value, dict) or value.get("category") != "interest":
            continue
        index, quote = value.get("source_index"), value.get("quote")
        topic, keywords = value.get("topic"), value.get("keywords", [])
        if (
            type(index) is not int
            or not 0 <= index < len(sources)
            or not isinstance(quote, str)
            or not 3 <= len(quote.strip()) <= len(quote) <= 240
            or quote not in sources[index]
            or private_text(sources[index])
            or _EXCLUDED_CONTEXT.search(sources[index])
            or not isinstance(topic, str)
            or not 2 <= len(topic.strip()) <= len(topic) <= 80
            or not re.search(r"\w", topic)
            or topic.casefold() not in quote.casefold()
            or not isinstance(keywords, list)
        ):
            continue
        words = [
            word
            for word in keywords[:6]
            if isinstance(word, str)
            and 1 <= len(word.strip()) <= len(word) <= 32
            and word.casefold() in quote.casefold()
        ]
        topic = topic.strip()
        key = topic_key(topic)
        if key not in signals or not signals[key].explicit:
            signals[key] = InterestSignal(
                topic,
                unique_keywords(words),
                quote,
                _explicit_interest(sources[index], quote, topic),
            )
    return list(signals.values())[:2]
