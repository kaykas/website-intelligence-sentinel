# Security Policy

## Supported Versions

Only the latest v0.1.x release is currently supported with security updates.

## Credential Handling Principles

WIS is designed so secrets never enter source control:

- All external connector credentials are read exclusively from environment variables (see `.env.example`).
- `wis.config.json` must never store API keys, OAuth tokens, or service-account JSON payloads.
- `scripts/check-oss-hygiene.mjs` runs in CI to catch accidentally committed credentials, private keys, or local machine paths before merge.

## Reporting a Vulnerability

If you discover a security vulnerability (such as path traversal, unsafe file writes, credential leakage, or MCP command injection):

1. Do not open a public issue containing exploit details or exposed secrets.
2. Report it privately through GitHub Security Advisories on this repository (or contact the maintainers privately).
3. Include reproduction steps, affected versions, and suggested remediation if available.

We aim to acknowledge reports within 72 hours and publish a verified fix promptly.
