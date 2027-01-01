"""Check specific claims against the passages cited in a Run's final answer."""

import re
from dataclasses import dataclass
from typing import Any

# The Run API normalizes legacy links before exposing the answer to the evaluator.
_SOURCE_LINK = re.compile(r"\[[^\[\]\r\n]*\]\(#nexaflow-source-([0-9a-f]{16})\)")


@dataclass(frozen=True)
class CitationExpectation:
    claim: str
    document: str
    quote: str
    knowledge_base: str = ""

    def matches(self, passage: dict[str, Any]) -> bool:
        return (
            passage.get("document") == self.document
            and (
                not self.knowledge_base
                or passage.get("knowledge_base") == self.knowledge_base
            )
            and isinstance(passage.get("content"), str)
            and self.quote in passage["content"]
        )


def citation_expectations(value: Any) -> tuple[CitationExpectation, ...]:
    if not isinstance(value, list) or len(value) > 50:
        raise ValueError("expect.citations must be an array of at most 50 rules.")
    rules = []
    limits = {"claim": 2000, "document": 255, "quote": 2000, "knowledge_base": 120}
    for item in value:
        if not isinstance(item, dict) or item.keys() - limits.keys():
            raise ValueError(
                "Each expect.citations rule must contain only supported fields."
            )
        fields = {}
        for key, limit in limits.items():
            if key == "knowledge_base" and key not in item:
                continue
            text = item.get(key)
            if not isinstance(text, str) or not text.strip() or len(text) > limit:
                raise ValueError(
                    f"expect.citations.{key} must be a non-empty string up to {limit} characters."
                )
            fields[key] = text.strip()
        rules.append(CitationExpectation(**fields))
    return tuple(rules)


def _linked_claims(answer: str) -> list[tuple[str, str]]:
    """Consecutive source links share the same preceding claim."""
    links = []
    end = 0
    preceding = ""
    for match in _SOURCE_LINK.finditer(answer):
        text = answer[end : match.start()].strip()
        if text:
            preceding = text
        links.append((preceding, match[1]))
        end = match.end()
    return links


def evaluate_citations(
    rules: tuple[CitationExpectation, ...],
    answer: str,
    sources: tuple[dict[str, Any], ...],
    hits: tuple[dict[str, Any], ...],
) -> list[str]:
    if not rules:
        return []
    links = _linked_claims(answer)
    failures = []
    for index, rule in enumerate(rules, 1):
        matching = [source for source in sources if rule.matches(source)]
        if not matching and not any(rule.matches(hit) for hit in hits):
            failures.append(f"retrieval:{index}:missing")
        # A successful retrieval or a previous answer's source alone cannot pass.
        refs = {
            ref
            for text, ref in links
            if text.endswith(rule.claim)
            or text.rstrip("。！？.!? \t").endswith(rule.claim)
        }
        if rule.claim not in answer:
            failures.append(f"citation:{index}:claim_missing")
        elif not refs:
            failures.append(f"citation:{index}:link_missing")
        elif not any(source.get("source_ref") in refs for source in matching):
            failures.append(f"citation:{index}:source_mismatch")
    return failures
