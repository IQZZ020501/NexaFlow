import ipaddress
import re
from urllib.parse import urlsplit

PYTHON_PACKAGE_DOMAINS = ("pypi.org", "files.pythonhosted.org")
NODE_PACKAGE_DOMAINS = ("registry.npmjs.org",)

# Static deny sets take precedence over DNS-derived allow sets in dns+nft.
# Loopback within an execution can host MCP helper processes; it is not the
# business host's loopback. The host/control-plane networks remain unreachable.
DENIED_NETWORKS = (
    "0.0.0.0/8",
    "10.0.0.0/8",
    "100.64.0.0/10",
    "127.0.0.0/8",
    "169.254.0.0/16",
    "172.16.0.0/12",
    "192.0.0.0/24",
    "192.168.0.0/16",
    "198.18.0.0/15",
    "224.0.0.0/4",
    "240.0.0.0/4",
    "::/128",
    "::1/128",
    "fc00::/7",
    "fe80::/10",
    "ff00::/8",
)


def validate_egress_domain(value: str) -> str:
    if not isinstance(value, str) or len(value) > 253:
        raise ValueError("Egress requires a bounded public domain name.")
    domain = value.removeprefix("*.").lower()
    try:
        ipaddress.ip_address(domain)
    except ValueError:
        pass
    else:
        raise ValueError("Egress domain allowlists cannot contain IP addresses.")
    labels = domain.split(".")
    if (
        len(labels) < 2
        or any(
            not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
            for label in labels
        )
        or labels[-1].isdigit()
        or domain.endswith((".local", ".localhost", ".internal", ".localdomain"))
    ):
        raise ValueError("Egress requires a public domain name, not a local address.")
    return ("*." if value.startswith("*.") else "") + domain


def exact_domain(value: str) -> str:
    domain = validate_egress_domain(value)
    if domain.startswith("*.") or domain != value:
        raise ValueError("Use exact lowercase public domains.")
    return domain


def requested_domains(requested: object) -> list[str]:
    if not isinstance(requested, list) or not 1 <= len(requested) <= 8:
        raise ValueError("A network command requires 1 to 8 public domains.")
    return list(dict.fromkeys(exact_domain(value) for value in requested))


def command_domains(settings, requested: object) -> list[str]:
    """The interactive grant covers one command and at most eight exact DNS names."""
    mode = settings.opensandbox_command_network
    if mode not in {"allowlist", "public"}:
        raise ValueError("Network commands are disabled.")
    domains = requested_domains(requested)
    for domain in domains:
        if mode == "allowlist" and domain not in settings.opensandbox_command_domains:
            raise ValueError("Command domain is outside the deployment allowlist.")
    return domains


def egress_decision(rules: dict[str, str], domains: list[str]) -> str:
    """One denial blocks a whole command. A partial allow still requires consent."""
    actions = {rules.get(domain, "ask") for domain in domains}
    if "deny" in actions:
        return "deny"
    return "allow" if actions == {"allow"} else "ask"


def http_destination(url: str) -> str:
    """Require a literal origin. Dynamic values belong in params and JSON."""
    parts = urlsplit(url)
    if (
        parts.scheme not in {"http", "https"}
        or not url.startswith(f"{parts.scheme}://")
        or any(ord(char) < 33 or char in "\\?#{}" or ord(char) == 127 for char in url)
    ):
        raise ValueError("Use a static HTTP(S) URL without query or fragment.")
    # Validate the full authority to reject userinfo, ports and ambiguous hosts.
    return exact_domain(parts.netloc)
