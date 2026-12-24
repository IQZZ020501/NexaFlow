"""Read a single public page without user credentials or redirects."""


async def fetch_public_page(url: str) -> tuple[str, str]:
    from app.adapters.knowledge_web import fetch_page

    return await fetch_page(url)
