"""Exercise real OIDC redirects, signing and verification with an isolated HTTP provider."""

import asyncio
import socket
import time
from base64 import b64encode, urlsafe_b64encode
from hashlib import sha256
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httpx2
import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from tests.support import activate_admin, auth_headers, test_client

from app.adapters.identity import oidc
from app.infra.db.repositories.identity import enterprise as identity_repository
from app.infra.db.session import get_session_factory

ISSUER = "https://login.example.org/realms/staff"
CLIENT = "workspace-client"
SECRET = "test-client-secret"
CALLBACK = "/api/v1/auth/enterprise/callback/oidc"
CONFIG = {"name": "Staff SSO", "client_id": CLIENT, "issuer_url": ISSUER}


def read_identity(connection_id: str, subject_id: str):
    async def read():
        async with get_session_factory()() as db:
            return await identity_repository.get_identity_by_subject(
                db, connection_id, subject_id
            )

    return asyncio.run(read())


class Provider:
    def __init__(self, issuer=ISSUER):
        self.issuer = issuer
        self.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        self.metadata = {
            "issuer": issuer,
            "authorization_endpoint": f"{issuer}/authorize?lang=en",
            "token_endpoint": f"{issuer}/token",
            "jwks_uri": "https://keys.example.org/jwks"
            if issuer == ISSUER
            else f"{issuer}/jwks",
            "response_types_supported": ["code"],
            "code_challenge_methods_supported": ["S256"],
            "id_token_signing_alg_values_supported": ["RS256"],
            "token_endpoint_auth_methods_supported": ["client_secret_basic"],
            "authorization_response_iss_parameter_supported": True,
        }
        self.query = {}
        self.overrides = {}
        self.token_requests = 0
        self.jwks_requests = 0
        self.bad_key = False
        self.unavailable = False

    def handle(self, request):
        url = str(request.url)
        assert "cookie" not in request.headers
        if url == self.issuer + "/.well-known/openid-configuration":
            assert "authorization" not in request.headers
            if self.unavailable:
                return httpx2.Response(503, json={"message": SECRET})
            return httpx2.Response(200, json=self.metadata)
        if url == self.metadata["jwks_uri"]:
            assert "authorization" not in request.headers
            self.jwks_requests += 1
            key = self.key
            if self.bad_key:
                key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
            public = jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key(), as_dict=True)
            return httpx2.Response(
                200, json={"keys": [{**public, "kid": "key1", "use": "sig"}]}
            )
        assert url == self.metadata["token_endpoint"]
        assert request.method == "POST"
        self.token_requests += 1
        data = parse_qs(request.content.decode())
        assert data["grant_type"] == ["authorization_code"]
        assert data["redirect_uri"] == self.query["redirect_uri"]
        assert data["code"] == ["test-code"]
        digest = sha256(data["code_verifier"][0].encode()).digest()
        assert self.query["code_challenge"] == [
            urlsafe_b64encode(digest).rstrip(b"=").decode()
        ]
        if (
            "client_secret_basic"
            in self.metadata["token_endpoint_auth_methods_supported"]
        ):
            expected = b64encode(f"{CLIENT}:{SECRET}".encode()).decode()
            assert request.headers["Authorization"] == f"Basic {expected}"
            assert "client_secret" not in data
        else:
            assert data["client_id"] == [CLIENT] and data["client_secret"] == [SECRET]
            assert "authorization" not in request.headers
        now = int(time.time())
        token = jwt.encode(
            {
                "iss": self.issuer,
                "aud": CLIENT,
                "iat": now,
                "exp": now + 120,
                "sub": "employee-1",
                "nonce": self.query["nonce"][0],
                "name": "Team member",
                "email": "admin@app.local",
                "email_verified": True,
                **self.overrides,
            },
            self.key,
            algorithm="RS256",
            headers={"kid": "key1"},
        )
        return httpx2.Response(200, json={"id_token": token, "access_token": "unused"})


def check_oidc():
    provider = Provider()
    dns = {
        "login.example.org": ["93.184.216.34"],
        "keys.example.org": ["93.184.216.35"],
    }

    def resolve(host, port, *args, **kwargs):
        if host not in dns:
            raise socket.gaierror()
        return [(0, 0, 0, "", (ip, port)) for ip in dns[host]]

    def transport(destination):
        assert destination.addresses == tuple(dns[destination.hostname])

        def handle(request):
            assert destination.hostname == request.url.host
            assert destination.port == (
                request.url.port or (443 if request.url.scheme == "https" else 80)
            )
            return provider.handle(request)

        return httpx2.MockTransport(handle)

    with (
        patch.object(oidc, "_pinned_http_transport", side_effect=transport),
        patch.object(socket, "getaddrinfo", side_effect=resolve),
        test_client() as client,
    ):
        token, workspace_id = activate_admin(client)
        admin = auth_headers(token)
        base = f"/api/v1/admin/enterprise-identity/workspaces/{workspace_id}"
        path = f"{base}/connections/oidc"

        def save(**changes):
            return client.put(path, headers=admin, json={**CONFIG, **changes})

        for issuer in (
            "ftp://example.org",
            "http://localhost:8080",
            "http://[::1]:8080",
            "http://169.254.169.254",
            "http://[fd00:ec2::254]",
            "http://100.100.100.200",
            "http://0.0.0.0",
            "http://192.168.1.4:0",
            "http://[::ffff:127.0.0.1]",
            "http://bad host",
            "https://127.0.0.1",
            "https://user@login.example.org",
            "https://login.example.org?x=1",
            ISSUER + "#fragment",
            ISSUER + "/.well-known/openid-configuration",
        ):
            assert (
                save(issuer_url=issuer, enabled=False, client_secret=SECRET).status_code
                == 422
            )
        for issuer in (
            "http://sso.example.org",
            "http://keycloak:8080/realms/staff",
            "http://sso.internal:8080",
            "https://sso.local",
            "http://192.168.1.4:8080",
            "https://10.0.0.10:8443",
            "http://[fd12:3456::1]:8080",
        ):
            asyncio.run(oidc.check_issuer(issuer, enabled=False))
        assert save(issuer_url=None).status_code == 422
        assert save(client_secret=SECRET, client_id=None).status_code == 422
        assert save().status_code == 422
        with patch.dict(provider.metadata, issuer="https://another.example.org"):
            assert save(client_secret=SECRET).status_code == 422
        with patch.dict(
            provider.metadata, token_endpoint="http://insecure.example.org"
        ):
            assert save(client_secret=SECRET).status_code == 422
        with patch.dict(
            provider.metadata, token_endpoint_auth_methods_supported=["none"]
        ):
            assert save(client_secret=SECRET).status_code == 422
        for addresses in ([], ["10.1.2.3"], ["93.184.216.35", "169.254.169.254"]):
            with patch.dict(dns, {"keys.example.org": addresses}):
                assert save(client_secret=SECRET).status_code == 422
        with patch.dict(provider.metadata, jwks_uri="https://unknown.example.org/keys"):
            assert save(client_secret=SECRET).status_code == 422
        result = save(client_secret=SECRET)
        assert result.status_code == 200, result.text
        saved = result.json()
        assert (
            saved["callback_url"].endswith(CALLBACK) and saved["issuer_url"] == ISSUER
        )
        assert SECRET not in result.text and saved["has_client_secret"]
        assert save().status_code == 200
        public = client.get("/api/v1/auth/enterprise/connections")
        assert ISSUER not in public.text and CLIENT not in public.text
        entry = public.json()["connections"][0]
        assert entry["name"] == "Staff SSO" and entry["provider"] == "oidc"
        start_path = urlsplit(entry["start_url"]).path

        def start():
            response = client.get(
                start_path, params={"next": "/app/models"}, follow_redirects=False
            )
            assert response.status_code == 302, response.text
            location = response.headers["location"]
            assert location.startswith(provider.issuer + "/authorize?lang=en&")
            query = parse_qs(urlsplit(location).query)
            assert query["response_type"] == ["code"] and query["client_id"] == [CLIENT]
            assert query["scope"] == ["openid profile email"]
            assert query["code_challenge_method"] == ["S256"]
            assert query["redirect_uri"] == [saved["callback_url"]]
            assert query["state"] != query["nonce"]
            assert "code_verifier" not in query and SECRET not in location
            provider.query = query
            return query["state"][0]

        def finish(state, **params):
            response = client.get(
                CALLBACK,
                params={
                    "code": "test-code",
                    "iss": provider.issuer,
                    "state": state,
                    **params,
                },
                follow_redirects=False,
            )
            assert response.status_code == 303, response.text
            return response.headers["location"]

        for params, error in (
            ({"error": "access_denied"}, "provider_error"),
            ({"code": "test-code"}, "invalid_state"),
            ({"state": "short", "code": "test-code"}, "invalid_state"),
            ({"state": "s" * 32, "code": ""}, "provider_error"),
        ):
            failed = client.get(CALLBACK, params=params, follow_redirects=False)
            assert failed.status_code == 303, failed.text
            assert f"/login?error={error}" in failed.headers["location"]
        assert provider.token_requests == 0
        original = start()
        provider.overrides = {"iat": int(time.time()) + 30, "nbf": int(time.time()) + 30}
        redirect = finish(original)
        provider.overrides = {}
        assert "/auth/complete?" in redirect and "next=%2Fapp%2Fmodels" in redirect, (
            redirect
        )
        assert "error=invalid_state" in finish(original)
        refresh = client.post("/api/v1/auth/refresh")
        assert refresh.status_code == 200, refresh.text
        member = auth_headers(refresh.json()["access_token"])
        me = client.get("/api/v1/auth/me", headers=member).json()
        assert me["memberships"] == [{"workspace_id": workspace_id, "role": "member"}]
        assert me["user"]["email"].endswith("@sso.nexaflow.invalid")
        assert me["user"]["name"] == "Team member" and not me["user"]["is_global_admin"]
        assert client.put(path, headers=member, json=CONFIG).status_code == 403
        identity = read_identity(saved["id"], "employee-1")
        assert (
            identity.user_id == me["user"]["id"] and identity.email == "admin@app.local"
        )
        assert (
            me["user"]["id"]
            != client.get("/api/v1/auth/me", headers=admin).json()["user"]["id"]
        )
        assert "error=provider_error" in finish(
            start(), iss="https://other.example.org"
        )
        assert provider.token_requests == 1
        in_flight = start()
        assert save(name="Renamed").status_code == 200
        assert "error=provider_error" in finish(in_flight)
        assert provider.token_requests == 1
        for overrides in (
            {"aud": "wrong"},
            {"iss": "https://other.example.org"},
            {"nonce": "wrong"},
            {"azp": "wrong"},
            {"aud": [CLIENT, "other"]},
            {"sub": ""},
            {"sub": "x" * 256},
            {"exp": 1},
            {"exp": int(time.time()) - 90},
            {"nbf": int(time.time()) + 90},
            {"iat": int(time.time()) + 90},
            {"iat": int(time.time()) + 3600},
        ):
            provider.overrides = overrides
            assert "error=provider_error" in finish(start())
        provider.overrides = {}
        provider.bad_key = True
        assert "error=provider_error" in finish(start())
        provider.bad_key = False
        provider.metadata["token_endpoint_auth_methods_supported"] = [
            "client_secret_post"
        ]
        provider.metadata["authorization_response_iss_parameter_supported"] = False
        provider.overrides = {
            "email_verified": False,
            "azp": CLIENT,
            "aud": [CLIENT, "other"],
        }
        assert "/auth/complete?" in finish(start())
        repeated = read_identity(saved["id"], "employee-1")
        assert repeated.id == identity.id and repeated.user_id == me["user"]["id"]
        assert (
            repeated.email is None and provider.jwks_requests == provider.token_requests
        )
        assert save(client_id="new-client").status_code == 422
        assert (
            save(issuer_url="https://new.example.org", enabled=False).status_code == 422
        )
        provider.unavailable = True
        failed = client.get(start_path, follow_redirects=False)
        assert "error=provider_error" in failed.headers["location"]
        assert save(enabled=False).status_code == 200
        assert client.get("/api/v1/auth/me", headers=member).status_code == 401
        assert client.get(start_path, follow_redirects=False).status_code == 404
        assert (
            client.get("/api/v1/auth/enterprise/connections").json()["connections"]
            == []
        )
        provider.unavailable = False
        assert save(enabled=True).status_code == 200
        assert "/auth/complete?" in finish(start())
        assert read_identity(saved["id"], "employee-1").user_id == me["user"]["id"]
        logs = client.get(
            "/api/v1/admin/system-logs?event=enterprise_identity.login_failed",
            headers=admin,
        )
        assert (
            "oidc-id-token" in logs.text
            and SECRET not in logs.text
            and "test-code" not in logs.text
        )

        for issuer, address in (
            ("http://keycloak.internal:8080/realms/staff", "10.20.30.40"),
            ("http://192.168.1.4:8080/realms/staff", "192.168.1.4"),
            ("https://sso.local/realms/staff", "172.24.0.3"),
            ("http://[fd12:3456::1]:8080/realms/staff", "fd12:3456::1"),
            ("http://login.example.org/realms/staff", "93.184.216.34"),
        ):
            provider = Provider(issuer)
            host = urlsplit(issuer).hostname
            dns[host] = [address]
            if issuer.startswith("http://"):
                with patch.dict(
                    provider.metadata, token_endpoint="http://keys.example.org/token"
                ):
                    assert (
                        save(issuer_url=issuer, client_secret=SECRET).status_code == 422
                    )
            result = save(issuer_url=issuer, client_secret=SECRET)
            assert result.status_code == 200 and result.json()["issuer_url"] == issuer
            pending = start()
            # A newly resolved host must still pass validation before sending the secret.
            with patch.dict(dns, {host: ["127.0.0.1"]}):
                assert "error=provider_error" in finish(pending)
                assert provider.token_requests == 0
            assert "/auth/complete?" in finish(start())
            assert provider.token_requests == provider.jwks_requests == 1
            assert read_identity(saved["id"], "employee-1").user_id != me["user"]["id"]


if __name__ == "__main__":
    check_oidc()
