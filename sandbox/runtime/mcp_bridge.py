"""One stdio server per guest, exposed only through authenticated MCP HTTP."""

import asyncio
import hmac
import json
import math
import sys
from pathlib import Path

import uvicorn
from mcp import Client
from mcp.client.stdio import StdioServerParameters, stdio_client
from mcp.server.lowlevel import Server
from starlette.responses import JSONResponse
from starlette.routing import Route

TOKEN_HEADER = b"x-nexaflow-mcp-token"


class TokenAuth:
    def __init__(self, app, token):
        self.app = app
        self.expected = f"Bearer {token}".encode()

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            value = dict(scope["headers"]).get(TOKEN_HEADER, b"")
            if not hmac.compare_digest(value, self.expected):
                await JSONResponse({"error": "unauthorized"}, status_code=401)(scope, receive, send)
                return
        await self.app(scope, receive, send)


async def serve(payload):
    config = payload["config"]
    token = payload["token"]
    if not isinstance(token, str) or not 32 <= len(token) <= 128:
        raise ValueError("Invalid bridge token.")
    timeout = payload.get("timeout_seconds", 30)
    if type(timeout) not in (int, float) or not math.isfinite(timeout) or not 0 < timeout <= 300:
        raise ValueError("Invalid MCP timeout.")
    transport = stdio_client(
        StdioServerParameters(
            command=config["command"],
            args=config.get("args", []),
            cwd=config.get("cwd"),
            env={"TZ": "Asia/Shanghai", **config.get("env", {})},
        )
    )
    async with Client(transport, cache=None, read_timeout_seconds=timeout) as client:
        async def list_tools(_context, params):
            return await client.list_tools(cursor=params.cursor if params else None, cache_mode="reload")

        async def call_tool(_context, params):
            return await client.call_tool(
                params.name,
                params.arguments or {},
                meta=params.meta,
                read_timeout_seconds=timeout,
            )

        async def health(_request):
            try:
                async with asyncio.timeout(min(2, timeout)):
                    # Modern MCP removed ping. This bridge only hosts tool servers.
                    await client.list_tools(cache_mode="reload")
            except Exception:
                return JSONResponse({"ready": False}, status_code=503)
            return JSONResponse({"ready": True})

        server = Server("nexaflow-stdio-bridge", on_list_tools=list_tools, on_call_tool=call_tool)
        app = server.streamable_http_app(host="0.0.0.0", custom_starlette_routes=[Route("/health", health)], max_request_body_size=8 * 1024 * 1024)
        await uvicorn.Server(uvicorn.Config(TokenAuth(app, token), host="0.0.0.0", port=18081, log_level="error", access_log=False)).serve()


def main():
    config_path = Path(sys.argv[1])
    payload = config_path.read_bytes()
    try:
        config_path.unlink()
    except OSError:
        pass
    if len(payload) > 256 * 1024:
        raise ValueError("Bridge configuration is too large.")
    asyncio.run(serve(json.loads(payload)))


if __name__ == "__main__":
    main()
