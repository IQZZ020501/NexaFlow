# Security Policy

## Supported Versions

Security fixes are applied to the latest release and the `main` branch.

| Version | Supported |
| --- | --- |
| Latest release / `main` | Yes |
| Older releases | No |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues, discussions, or pull requests.

Instead, report vulnerabilities privately through GitHub Security Advisories:

- <https://github.com/IQZZ020501/NexaFlow/security/advisories/new>

When reporting, please include as much of the following as you can:

- Affected component or area (API, auth/SSO, OpenSandbox execution, MCP/integrations, frontend preview, deployment)
- Clear reproduction steps or a minimal proof of concept
- Expected security boundary vs. actual behavior and potential impact
- Suggested fix or mitigation, if you have one

Do not include real user data, private keys, or live third-party credentials in your report.

## Disclosure Process

We will acknowledge your report as soon as possible, investigate and validate the issue, and coordinate a fix before public disclosure.

## Deployment Security Baseline

For self-hosted deployments, review the security checklist in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and [deploy/opensandbox/README.md](deploy/opensandbox/README.md), including unique random secrets, HTTPS termination, private backing services, and dedicated Kata/VM execution hosts when stronger kernel isolation is required.
