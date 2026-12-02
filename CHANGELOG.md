# Changelog

All notable changes to Website Intelligence Sentinel (`wis-oss`) are documented in this file.

The format is based on Keep a Changelog, and this project follows Semantic Versioning.

## [0.2.0] - 2026-12-01

### Added
- **XML Sitemap Generator (`wis sitemap` and `wis aeo-init --with-sitemap`)**: Generates canonical `public/sitemap.xml` files from discovered local pages and configured routes, with deterministic URL ordering and XML escaping (`generateSitemapXml`, `writeSitemapXml`).
- **MCP `wis_aeo_init` Tool**: Exposes AEO/GEO and sitemap scaffolding directly over MCP (`llms.txt`, `llms-full.txt`, train-vs-cite `robots.txt`, and optional `sitemap.xml`) with dry-run previews and project-root containment.
- **Git Pre-Commit Staged Mode (`wis gate --staged`)**: Checks only git-staged files (`ACMR`) so teams and Claude Code hooks can run fast pre-commit copy and design quality checks.
- **Topic Ledger Lifecycle Controls**: Added `--complete <slug>` and `--dismiss <slug>` flags to `wis topics`, `markPublished` and `markDismissed` inputs on the `wis_topics` MCP tool, and programmatic `updateTopicStatus` helper.
- **SvelteKit and Framework Link Auditing**: Added SvelteKit route discovery (`src/routes/**/+page.{svelte,svx,md}`), JSX/Astro/Svelte `<Link href="...">` internal link checks, Markdown `[label](/path)` internal link resolution in `.md`/`.mdx`/`.svx` files, and `relative_canonical` warnings when `<link rel="canonical">` omits an absolute `http(s)` origin.
- **Non-Destructive `.mcp.json` Merging**: `wis init --claude` now merges `mcpServers.wis` into an existing `.mcp.json` file without overwriting other configured MCP servers.
- **Single-Source Version Export**: Added `WIS_VERSION` (`src/version.ts`) shared across CLI output, MCP `serverInfo.version`, and dashboard footers.

### Security
- **Pre-Hop Redirect SSRF Validation**: `verifyLiveSite` and `safeFetchText` now follow HTTP redirects manually (up to 5 hops) and validate every `Location` target against scheme, link-local, `0.0.0.0`, and cloud metadata IP blocklists before issuing the next request.
- **Hardened Local Crawler Fallback**: `LocalCrawlerConnector.scrapeUrl` now uses `safeFetchText` (enforcing URL scheme/SSRF checks, 12-second timeouts, and the 2 MB streaming body cap) and linear-time HTML block stripping.
- **Hardened MCP Stdio Framing**: `startMcpStdioServer` now parses `Content-Length` headers case-insensitively on raw byte offsets (supporting multi-header LSP/MCP frames and multi-byte UTF-8 payloads) and enforces a 4 MB maximum message size (`MAX_MCP_MESSAGE_BYTES`).
- **Dashboard `siteUrl` Href Guard**: `renderDashboardHtml` validates `http(s)` schemes on the header `siteUrl` anchor to block `javascript:` or `data:` URLs when invoked programmatically.

## [0.1.0] - 2026-12-01

### Added
- Initial MIT release of Website Intelligence Sentinel (`wis-oss`) with zero runtime npm dependencies.
- Six deterministic local-first protocols: Technical SEO Audit (`wis audit`), AEO/GEO Substrate (`wis aeo-init`), Content Topic Discovery (`wis topics`), Anti-AI Copy and Design Quality Gates (`wis gate`), Live Post-Deploy Verification (`wis verify`), and Self-Contained HTML Dashboard (`wis dashboard`).
- JSON-RPC 2.0 stdio MCP server (`wis mcp`), Claude Code starter kit (`wis init --claude`), typed 5-capability Connector SPI with zero-key local defaults and GSC CSV parser, `LaneResultV1` 8-state receipt ledger, and automated OSS hygiene scanner (`scripts/check-oss-hygiene.mjs`).
