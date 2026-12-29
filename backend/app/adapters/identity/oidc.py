"""OpenID Connect discovery and the confidential-client authorization code flow."""

import asyncio
import ipaddress
import json
import re
import secrets
import socket
from base64 import urlsafe_b64encode
from hashlib import sha256
from typing import Any
from urllib.parse import parse_qsl, quote_plus, urlencode, urlsplit

import httpx2
import jwt
from cryptography.fernet import InvalidToken

from app.adapters.mcp.client import (
    McpResolvedDestination,
    _pinned_http_transport,
    is_private_address,
)
from app.entities.identity.enterprise import EnterpriseIdentityConnection
from app.infra.config.settings import Settings
from app.infra.http_clients import stateless_cookie_jar
from app.infra.security.keyring import application_secret_key
from app.infra.security.secrets import decrypt_secret, encrypt_secret
from app.ports.enterprise_identity import (
    EnterpriseProviderError,
    ExternalPrincipal,
    OidcCallback,
)

_ALGORITHMS = (
    "RS256",
    "RS384",
    "RS512",
    "PS256",
    "PS384",
    "PS512",
    "ES256",
    "ES384",
    "ES512",
)
_MAX_BYTES = 256 * 1024
_INTRANET = tuple(
    ipaddress.ip_network(cidr)
    for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7")
)
_HOST_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


def _error(operation: str, status: int | None = None) -> EnterpriseProviderError:
    # Only fixed operation labels and HTTP status may reach diagnostics.
    return EnterpriseProviderError(
        "OIDC provider request failed.", operation=operation, http_status=status
    )


def _allowed_address(value: str, *, intranet: bool) -> bool:
    address = ipaddress.ip_address(value.split("%", 1)[0])
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
        address = address.ipv4_mapped
    if str(address) in {"fd00:ec2::254", "168.63.129.16"}:
        return False
    return not is_private_address(str(address)) or (
        intranet and any(address in network for network in _INTRANET)
    )


def _endpoint(value: Any, *, issuer: bool = False) -> str:
    try:
        if (
            not isinstance(value, str)
            or not value.startswith(("https://", "http://"))
            or len(value) > 2048
            or not value.isascii()
            or any(ord(c) < 33 or ord(c) == 127 or c in "\\#{}" for c in value)
            or (
                issuer
                and (
                    "?" in value
                    or value.rstrip("/").endswith("/.well-known/openid-configuration")
                )
            )
        ):
            raise ValueError
        parts = urlsplit(value)
        host = parts.hostname or ""
        authority = f"[{host}]" if ":" in host else host
        if parts.port:
            authority += f":{parts.port}"
        if (
            not host
            or len(host) > 253
            or parts.netloc.lower() != authority
            or "%" in host
        ):
            raise ValueError
        try:
            address = ipaddress.ip_address(host)
        except ValueError:
            if (
                host == "localhost"
                or host.endswith(".localhost")
                or host.split(".")[-1].isdigit()
                or not all(_HOST_LABEL.fullmatch(label) for label in host.split("."))
            ):
                raise ValueError from None
        else:
            if not _allowed_address(str(address), intranet=True):
                raise ValueError
        if any(
            segment.lower().replace("%2e", ".") in {".", ".."}
            for segment in parts.path.split("/")
        ):
            raise ValueError
    except ValueError as exc:
        raise _error("oidc-issuer" if issuer else "oidc-discovery") from exc
    return value


async def check_issuer(issuer: str, *, enabled: bool) -> None:
    if enabled:
        await discover(issuer)
    else:
        # Admins must be able to disable an unavailable provider.
        _endpoint(issuer, issuer=True)


async def _destination(url: str, *, intranet: bool) -> McpResolvedDestination:
    parts = urlsplit(url)
    host = parts.hostname or ""
    port = parts.port or (443 if parts.scheme == "https" else 80)
    try:
        async with asyncio.timeout(10):
            rows = await asyncio.get_running_loop().getaddrinfo(
                host, port, type=socket.SOCK_STREAM
            )
    except (OSError, TimeoutError, UnicodeError) as exc:
        raise _error("oidc-discovery") from exc
    addresses = tuple(dict.fromkeys(str(row[4][0]) for row in rows))
    if not addresses or not all(
        _allowed_address(ip, intranet=intranet) for ip in addresses
    ):
        raise _error("oidc-discovery")
    return McpResolvedDestination(host, port, addresses)


async def _json(
    operation: str, url: str, destination: McpResolvedDestination, **kwargs: Any
) -> dict[str, Any]:
    # Pin each connection to the checked DNS answers while retaining TLS hostname verification.
    try:
        async with (
            asyncio.timeout(12),
            httpx2.AsyncClient(
                transport=_pinned_http_transport(destination),
                trust_env=False,
                follow_redirects=False,
                timeout=10,
                cookies=stateless_cookie_jar(),
                headers={"Accept": "application/json", "Accept-Encoding": "identity"},
            ) as client,
            client.stream("POST" if kwargs else "GET", url, **kwargs) as response,
        ):
            if response.status_code != 200:
                raise _error(operation, response.status_code)
            body = bytearray()
            async for chunk in response.aiter_bytes(chunk_size=8192):
                if len(body) + len(chunk) > _MAX_BYTES:
                    raise _error(operation)
                body.extend(chunk)
        payload = json.loads(body)
        if not isinstance(payload, dict) or "error" in payload:
            raise _error(operation)
        return payload
    except (httpx2.HTTPError, OSError, TimeoutError, ValueError, RecursionError) as exc:
        raise _error(operation) from exc


async def discover(issuer: str) -> dict[str, Any]:
    url = (
        _endpoint(issuer, issuer=True).rstrip("/") + "/.well-known/openid-configuration"
    )
    destination = await _destination(url, intranet=True)
    metadata = await _json("oidc-discovery", url, destination)
    # Only a configured intranet issuer may discover more intranet endpoints.
    intranet = all(is_private_address(ip) for ip in destination.addresses)
    methods = metadata.get(
        "token_endpoint_auth_methods_supported", ["client_secret_basic"]
    )
    algorithms = metadata.get("id_token_signing_alg_values_supported", ["RS256"])
    responses = metadata.get("response_types_supported", ["code"])
    pkce = metadata.get("code_challenge_methods_supported", ["S256"])
    if (
        metadata.get("issuer") != issuer
        or not all(
            isinstance(items, list) for items in (methods, algorithms, responses, pkce)
        )
        or "code" not in responses
        or "S256" not in pkce
    ):
        raise _error("oidc-discovery")
    method = next(
        (
            item
            for item in ("client_secret_basic", "client_secret_post")
            if item in methods
        ),
        None,
    )
    allowed = [alg for alg in _ALGORITHMS if alg in algorithms]
    if not method or not allowed:
        raise _error("oidc-discovery")
    endpoints = {
        key: _endpoint(metadata.get(key))
        for key in ("authorization_endpoint", "token_endpoint", "jwks_uri")
    }
    # Check the browser redirect too. A TLS issuer must never silently downgrade.
    origin = urlsplit(issuer)
    checked_hosts = {origin.hostname}
    for endpoint in endpoints.values():
        target = urlsplit(endpoint)
        if (origin.scheme == "https" and target.scheme != "https") or (
            origin.scheme == "http" and target.hostname != origin.hostname
        ):
            raise _error("oidc-discovery")
        if target.hostname not in checked_hosts:
            await _destination(endpoint, intranet=intranet)
            checked_hosts.add(target.hostname)
    return {
        **endpoints,
        "intranet": intranet,
        "method": method,
        "algorithms": allowed,
        "require_iss": metadata.get("authorization_response_iss_parameter_supported")
        is True,
    }


async def begin(
    connection: EnterpriseIdentityConnection,
    redirect_uri: str,
    state: str,
    settings: Settings,
) -> tuple[str, str]:
    metadata = await discover(connection.tenant_id)
    endpoint = metadata.pop("authorization_endpoint")
    verifier = secrets.token_urlsafe(48)
    nonce = secrets.token_urlsafe(32)
    params = {
        "response_type": "code",
        "client_id": connection.client_id,
        "redirect_uri": redirect_uri,
        "scope": "openid profile email",
        "state": state,
        "nonce": nonce,
        "code_challenge": urlsafe_b64encode(sha256(verifier.encode()).digest())
        .rstrip(b"=")
        .decode(),
        "code_challenge_method": "S256",
    }
    if any(
        key in params
        for key, _ in parse_qsl(urlsplit(endpoint).query, keep_blank_values=True)
    ):
        raise _error("oidc-discovery")
    # Keep the metadata, verifier and configuration revision bound to this single-use state.
    request = encrypt_secret(
        json.dumps(
            {
                **metadata,
                "verifier": verifier,
                "nonce": nonce,
                "issuer": connection.tenant_id,
                "client_id": connection.client_id,
                "redirect_uri": redirect_uri,
                "revision": connection.updated_at.isoformat(),
            }
        ),
        application_secret_key(settings),
    )
    separator = "&" if "?" in endpoint else "?"
    return endpoint + separator + urlencode(params), request


def _verify(
    token: str, jwks: dict[str, Any], request: dict[str, Any]
) -> ExternalPrincipal:
    header = jwt.get_unverified_header(token)
    alg = header.get("alg")
    kid = header.get("kid")
    keys = jwks.get("keys")
    if (
        not isinstance(alg, str)
        or alg not in request["algorithms"]
        or (kid is not None and not isinstance(kid, str))
        or not isinstance(keys, list)
        or header.get("crit")
    ):
        raise _error("oidc-id-token")
    candidates = [
        key
        for key in keys
        if isinstance(key, dict)
        and (kid is None or key.get("kid") == kid)
        and key.get("use", "sig") == "sig"
        and key.get("alg", alg) == alg
        and key.get("kty") == ("EC" if alg.startswith("ES") else "RSA")
        and "d" not in key
        and isinstance(key.get("key_ops", []), list)
        and "verify" in key.get("key_ops", ["verify"])
    ]
    if len(candidates) != 1:
        raise _error("oidc-id-token")
    key = jwt.PyJWK.from_dict(candidates[0], algorithm=alg)
    claims = jwt.decode(
        token,
        key,
        algorithms=[alg],
        issuer=request["issuer"],
        audience=request["client_id"],
        leeway=60,
        options={"require": ["iss", "sub", "aud", "exp", "iat", "nonce"]},
    )
    subject = claims["sub"]
    if (
        not isinstance(subject, str)
        or not subject.strip()
        or len(subject) > 255
        or not subject.isascii()
        or not subject.isprintable()
        or not isinstance(claims["nonce"], str)
        or not secrets.compare_digest(
            claims["nonce"].encode(), request["nonce"].encode()
        )
        or ("azp" in claims and claims["azp"] != request["client_id"])
        or (
            isinstance(claims["aud"], list)
            and len(claims["aud"]) > 1
            and "azp" not in claims
        )
        or any(type(claims[field]) not in (int, float) for field in ("exp", "iat"))
    ):
        raise _error("oidc-id-token")

    def text(field: str) -> str:
        value = claims.get(field)
        return value.strip() if isinstance(value, str) and value.isprintable() else ""

    return ExternalPrincipal(
        subject_id=subject,
        tenant_id=claims["iss"],
        display_name=text("name") or text("preferred_username") or subject,
        email=(text("email") or None) if claims.get("email_verified") is True else None,
    )


async def resolve(
    connection: EnterpriseIdentityConnection,
    client_secret: str,
    code: str,
    redirect_uri: str,
    callback: OidcCallback,
    settings: Settings,
) -> ExternalPrincipal:
    try:
        request = json.loads(
            decrypt_secret(
                callback.request_ciphertext, application_secret_key(settings)
            )
        )
        if (
            request["issuer"] != connection.tenant_id
            or request["client_id"] != connection.client_id
            or request["revision"] != connection.updated_at.isoformat()
            or request["redirect_uri"] != redirect_uri
            or (
                (callback.issuer is not None or request["require_iss"])
                and callback.issuer != connection.tenant_id
            )
        ):
            raise _error("oidc-state")
        data = {
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": redirect_uri,
            "code_verifier": request["verifier"],
        }
        auth = None
        if request["method"] == "client_secret_basic":
            auth = httpx2.BasicAuth(
                quote_plus(connection.client_id), quote_plus(client_secret)
            )
        else:
            data.update(client_id=connection.client_id, client_secret=client_secret)
        intranet = request.get("intranet", False)
        tokens = await _json(
            "oidc-token",
            request["token_endpoint"],
            await _destination(request["token_endpoint"], intranet=intranet),
            data=data,
            auth=auth,
        )
        token = tokens.get("id_token")
        if not isinstance(token, str) or not token or len(token) > 64 * 1024:
            raise _error("oidc-id-token")
        jwks = await _json(
            "oidc-jwks",
            request["jwks_uri"],
            await _destination(request["jwks_uri"], intranet=intranet),
        )
        return await asyncio.to_thread(_verify, token, jwks, request)
    except (
        InvalidToken,
        jwt.PyJWTError,
        ValueError,
        TypeError,
        KeyError,
        OverflowError,
        RecursionError,
    ) as exc:
        raise _error("oidc-id-token") from exc
