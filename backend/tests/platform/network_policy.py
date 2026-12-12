"""Administrator-only sandbox rules, stale writes, and immutable audit details."""

from app.ports.integrations import CLI_DOMAINS


def assert_network_policy(client, admin_headers, workspace_admin_headers):
    path = "/api/v1/admin/governance/network-policy"
    headers = admin_headers
    first = client.get(path, headers=headers)
    assert first.status_code == 200, first.text
    policy = first.json()
    assert policy["rules"] == [] and policy["revision"] == 0
    assert policy["package_domains"]["node"] == ["registry.npmjs.org"]
    assert policy["integration_domains"] == {
        key: {action: list(hosts) for action, hosts in groups.items()}
        for key, groups in CLI_DOMAINS.items()
    }
    assert client.get(path, headers=workspace_admin_headers).status_code == 403
    args = {"revision": 0, "rules": []}
    assert (
        client.put(path, headers=workspace_admin_headers, json=args).status_code == 403
    )
    for host in (
        "*.example.org",
        "EXAMPLE.org",
        "https://example.org",
        "localhost",
        "127.0.0.1",
        "192.168.0.1",
        "metadata.google.internal",
        "x.local",
    ):
        args["rules"] = [{"domain": host, "action": "allow"}]
        assert client.put(path, headers=headers, json=args).status_code == 422
    rules = [
        {"domain": "docs.example.org", "action": "allow"},
        {"domain": "files.example.org", "action": "ask"},
        {"domain": "registry.npmjs.org", "action": "deny"},
    ]
    args["rules"] = [rules[0]] * 2
    assert client.put(path, headers=headers, json=args).status_code == 422
    args["rules"] = rules
    saved = client.put(path, headers=headers, json=args)
    assert saved.status_code == 200, saved.text
    assert saved.json()["revision"] == 1 and saved.json()["rules"] == rules
    assert client.put(path, headers=headers, json=args).status_code == 409
    assert client.get(path, headers=headers).json() == saved.json()
    audit = client.get(
        "/api/v1/admin/audit-logs?action=sandbox.network_policy.update", headers=headers
    )
    assert audit.json()[0]["details"] == {
        "revision": 1,
        "previous_network_rules": {},
        "network_rules": {r["domain"]: r["action"] for r in rules},
    }
    cleared = client.put(path, headers=headers, json={"revision": 1, "rules": []})
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["revision"] == 2 and not cleared.json()["rules"]
