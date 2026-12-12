"""Browser OAuth endpoints for Dida and Feishu."""

import base64
import hashlib
import json
from urllib.parse import urlencode

import httpx2

from app.adapters.integrations import feishu
from app.adapters.mcp.client import public_http_transport
from app.infra.http_clients import shared_async_http_resource, stateless_cookie_jar
from app.ports.integrations import IntegrationProviderError

_LIMIT = 64 * 1024


def _integration_http_client() -> httpx2.AsyncClient:
    return shared_async_http_resource(
        "third-party-integrations",
        lambda: httpx2.AsyncClient(
            timeout=15,
            transport=public_http_transport(),
            cookies=stateless_cookie_jar(),
            follow_redirects=False,
            trust_env=False,
        ),
    )


async def _request(
    method,
    url,
    *,
    headers=None,
    data=None,
    body=None,
    limit=_LIMIT,
    oauth_pending=False,
):
    writing = method != "GET"
    try:
        async with _integration_http_client().stream(
            method, url, headers=headers or {}, data=data, json=body
        ) as response:
            raw = bytearray()
            async for chunk in response.aiter_bytes():
                raw.extend(chunk)
                if len(raw) > limit:
                    raise IntegrationProviderError(
                        "Integration response exceeds its limit.", uncertain=writing
                    )
            try:
                result = json.loads(raw) if raw else {}
            except ValueError:
                result = None
            if (
                oauth_pending
                and response.status_code in (200, 400)
                and isinstance(result, dict)
            ):
                return result
            if not 200 <= response.status_code < 300:
                raise IntegrationProviderError(
                    "Integration request failed. Check the account authorization and application permissions.",
                    uncertain=writing and response.status_code >= 500,
                    unauthorized=response.status_code == 401,
                )
            if not isinstance(result, dict):
                raise ValueError()
            return result
    except IntegrationProviderError:
        raise
    except (httpx2.ConnectError, httpx2.ConnectTimeout, httpx2.PoolTimeout) as exc:
        raise IntegrationProviderError(
            "Integration service could not be reached."
        ) from exc
    except Exception as exc:
        raise IntegrationProviderError(
            "Integration response was unavailable.", uncertain=writing
        ) from exc


def authorization_url(provider, client_id, redirect_uri, state, verifier, scopes):
    query = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "state": state,
        "scope": " ".join(scopes),
    }
    if provider == "dida":
        endpoint = "https://dida365.com/oauth/authorize"
    else:
        raise IntegrationProviderError("Unsupported integration provider.")
    query.update(
        code_challenge=base64.urlsafe_b64encode(
            hashlib.sha256(verifier.encode()).digest()
        )
        .rstrip(b"=")
        .decode(),
        code_challenge_method="S256",
    )
    return endpoint + "?" + urlencode(query)


async def register_public_client(provider, redirect_uri, scopes):
    if provider != "dida":
        raise IntegrationProviderError("Unsupported integration provider.")
    # Published at https://dida365.com/.well-known/oauth-authorization-server.
    result = await _request(
        "POST",
        "https://api.dida365.com/oauth/register",
        body={
            "client_name": "NexaFlow",
            "redirect_uris": [redirect_uri],
            "grant_types": ["authorization_code"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none",
            "scope": " ".join(scopes),
        },
    )
    client_id = result.get("client_id")
    if (
        not isinstance(client_id, str)
        or not 1 <= len(client_id) <= 256
        or any(ord(char) <= 32 for char in client_id)
        or result.get("token_endpoint_auth_method") != "none"
        or result.get("redirect_uris") != [redirect_uri]
    ):
        raise IntegrationProviderError(
            "Integration authorization failed. Please authorize again."
        )
    return client_id


async def exchange_tokens(provider, client_id, client_secret, **values):
    headers = {"Accept": "application/json"}
    if provider == "dida":
        grant = values.get("grant_type")
        valid_grant = (
            grant == "authorization_code" and bool(values.get("code_verifier"))
            or grant == "refresh_token" and bool(values.get("refresh_token"))
        )
        if client_secret or not valid_grant:
            raise IntegrationProviderError(
                "Integration authorization failed. Please authorize again."
            )
        values["client_id"] = client_id
        url = "https://api.dida365.com/oauth/token"
    else:
        raise IntegrationProviderError("Unsupported integration provider.")
    result = await _request(
        "POST",
        url,
        headers=headers,
        data=values,
    )
    if result.get("error") or result.get("code", 0) != 0:
        raise IntegrationProviderError(
            "Integration authorization failed. Please authorize again."
        )
    return result


async def feishu_authorization(action, credentials):
    return await feishu.authorize(action, credentials, _request)
