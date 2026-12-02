# Security Policy

## Supported Versions

Only the latest v0.2.x release is currently supported with security updates.

## Credential Handling Principles

WIS is designed so secrets never enter source control:

- All external connector credentials are read exclusively from environment variables (see `.env.example`).
- `wis.config.json` must never store API keys, OAuth tokens, or service-account JSON payloads.
- `scripts/check-oss-hygiene.mjs` runs in CI to catch accidentally committed credentials, private keys, or local machine paths before merge.

## Built-In Containment

WIS often runs against repositories and URLs its operator did not author, so these limits are enforced in code and covered by tests:

- **Outbound HTTP.** Verification and local crawling accept only `http:` and `https:` URLs without embedded credentials. Redirects are followed manually (5 hops at most) and each hop is validated before the request is sent. Response bodies are capped at 2 MB and every request has a timeout.
- **Metadata and link-local targets.** Requests to `169.254.0.0/16`, `0.0.0.0/8`, `fe80::/10`, the unspecified address `::`, cloud metadata addresses over IPv4 and IPv6, IPv4 addresses embedded in IPv6 (mapped, compatible, and NAT64 forms), and known metadata hostnames (with or without a trailing dot) are refused. Hostnames are also resolved before each request and refused when any DNS answer falls in those ranges.
- **Known limit.** DNS screening and the request itself are two separate lookups, so a hostile resolver can still change its answer in between. Loopback and private-network addresses stay reachable on purpose so local and preview builds can be verified. Do not expose `wis_verify` to untrusted callers on a host that can reach sensitive internal services.
- **File writes.** Project files (`llms.txt`, `llms-full.txt`, `robots.txt`, `sitemap.xml`, and the files `wis init` creates) must resolve inside the project root. A symbolic link that stays inside the project is followed; one that leaves it is refused, including a dangling link to a file that does not exist yet. The topic ledger, the receipt ledger, and the dashboard are never written through any symbolic link. `wis gate --fix` rewrites prose files only and skips any file reached through a symbolic link.
- **Config file.** A `wis.config.json` that is a symbolic link to a file outside its own directory is rejected before it is parsed.
- **File reads.** The SEO audit and all MCP tools skip files and directories whose real path leaves the project root.
- **MCP server.** Path arguments are confined to the server root, the dashboard output path must be an `.html` file, messages are capped at 4 MB, and malformed JSON-RPC input returns an error reply instead of stopping the server.

## Reporting a Vulnerability

If you discover a security vulnerability (such as path traversal, unsafe file writes, credential leakage, or MCP command injection):

1. Do not open a public issue containing exploit details or exposed secrets.
2. Report it privately through GitHub Security Advisories on this repository (or contact the maintainers privately).
3. Include reproduction steps, affected versions, and suggested remediation if available.

We aim to acknowledge reports within 72 hours and publish a verified fix promptly.
