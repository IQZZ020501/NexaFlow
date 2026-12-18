"""Public web search through a deployment-owned provider."""

from app.ports.errors import ExternalServiceError

MAX_RESULTS = 5
MAX_TITLE = 160
MAX_URL = 2048
MAX_SNIPPET = 500


class WebSearchError(ExternalServiceError):
    pass


async def search_web(base_url: str, query: str) -> list[dict[str, str]]:
    from app.adapters.searxng import search

    if not base_url:
        raise WebSearchError("Web search is not configured.")
    if not query.strip():
        raise WebSearchError("Enter a web search query.")
    return await search(base_url, query.strip())
