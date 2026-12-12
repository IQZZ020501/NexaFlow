"""Let idle message streams finish before Uvicorn waits for a reload."""

import asyncio

from uvicorn.protocols.http.httptools_impl import HttpToolsProtocol


class DevelopmentHTTPProtocol(HttpToolsProtocol):
    def connection_made(self, transport: asyncio.Transport) -> None:
        # Uvicorn copies application state into each HTTP request.
        self.app_state.setdefault("reload_event", asyncio.Event())
        super().connection_made(transport)

    def shutdown(self) -> None:
        # Lifespan shutdown runs only after all requests have finished.
        self.app_state["reload_event"].set()
        super().shutdown()
