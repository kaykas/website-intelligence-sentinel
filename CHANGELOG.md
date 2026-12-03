# Changelog

All notable changes to Website Intelligence Sentinel (`wis-oss`) are documented in this file.

The format is based on Keep a Changelog, and this project follows Semantic Versioning.

## [0.2.5] - 2026-12-03

Refines `wis verify` and `--compare-ua` for AI-Markdown endpoints, subpath URLs, and WAF bot challenges.

### Fixed
- **Markdown title parsing and HTML entity parity (`src/protocols/verify.ts`)**: `extractTitle` now reads titles from YAML frontmatter (`title:`) or leading ATX `#` headings when a response is served as `text/markdown`, and decodes HTML entities (such as `&amp;`) when reading `<title>` tags so browser-vs-crawler diffs do not emit false missing-title or title-diff alarms on sites serving Markdown to AI bots. Direct `--user-agent` page checks against `text/markdown` responses also skip HTML-only `<meta>` and `<link>` tag requirements.
- **Origin-root `robots.txt` and `llms.txt` lookups (`src/protocols/verify.ts`)**: When `wis verify` receives a URL with a path prefix (such as `/hc/en-us`), `/robots.txt` and `/llms.txt` are now checked at the domain root rather than under the subpath, while page routes and soft-404 probes continue to use the base path.
- **Clearer "Could not check" state for bot challenges (`src/protocols/verify.ts`, `src/cli.ts`)**: Automated requests blocked by a WAF or CDN bot challenge (such as `cf-mitigated: challenge` or challenge interstitial pages) now report `status: 'inconclusive'` (`blockedByBotCheck: true`) and print `[COULD NOT CHECK]` instead of a plain `[FAIL]` or false `[PASS]` when the browser baseline itself is challenged. Reports with only passing and bot-challenged checks record `BLOCKED` instead of `FIXED_UNVERIFIED`, while crawler-only blocks when the browser receives HTTP 200 still fail closed.

## [0.2.4] - 2026-12-03

Adds browser-vs-crawler User-Agent diffing to `wis verify` and MCP `wis_verify`, catching WAF and CDN bot rules that disagree with `robots.txt`.

### Added
- **Browser-vs-crawler User-Agent diff (`--compare-ua` / `--compare-crawlers` / `compareUserAgents`)**: Fetches each route as a standard browser and compares the response against `Googlebot`, `OAI-SearchBot`, and `GPTBot` (or a custom crawler list). Flags status-code divergence (such as browser 200 vs. crawler 403/429), bot challenge or block pages served only to crawlers, and title or canonical divergence between browser and crawler responses.

## [0.2.3] - 2026-12-03

Fixes a Next.js App Router false positive discovered by dogfooding `wis verify` across live Next.js sites.

### Fixed
- **False-positive error markers inside `<script>` payloads (`src/protocols/verify.ts`)**: `wis verify` previously matched visible error phrases such as `this page could not be found` against raw HTML, tripping on Next.js App Router's serialized default `notFound` RSC payload inside `self.__next_f.push(...)` scripts on healthy HTTP 200 pages. Visible error markers are now scanned after stripping `<script>`, `<style>`, and `<template>` blocks in linear time (`stripNonVisibleHtmlBlocks`), while structural error boundary markers (`__next_error__`) and visible rendered error pages continue to fail closed.

## [0.2.2] - 2026-12-03

Edge-plumbing verification checks for post-deploy CDN and crawler issues, covered by `test/v022-edge-plumbing.test.mjs`.

### Added
- **Canonical chain and loop detection (`wis verify` / `wis_verify`)**: `verifyLiveSite` extracts `<link rel="canonical">`, validates the resolved URL against the SSRF screen, and follows same-origin canonical hops (up to 5 hops) to catch canonical loops (`A -> B -> A`), redirect-induced canonical loops, broken canonical targets (non-200 HTTP status), and excessive chains. Cross-origin canonicals (such as preview deployments pointing to production) are validated without sending unsolicited third-party requests. Pass `--no-canonical-check` or `checkCanonicals: false` to opt out.
- **Synthetic soft-404 probe (`wis verify` / `wis_verify`)**: Probes a nonexistent URL (`/__wis-soft-404-probe-nonexistent` by default, customizable via `--soft-404-path` or `soft404Path`) to confirm the edge/CDN returns HTTP 404 or 410 instead of answering HTTP 200 on missing pages. Pass `--no-soft-404` or `checkSoft404: false` to opt out.
- **Custom `--user-agent` override (`wis verify` / `wis_verify`)**: Accepts `--user-agent <ua>` (or `userAgent` in the MCP tool and programmatic API) to test how a CDN or WAF responds to a specific crawler user-agent, rejecting control characters to prevent header injection.

## [0.2.1] - 2026-12-01

Independent review pass over v0.2.0. Each code change below is covered by a regression test in `test/v021-hardening.test.mjs`.

### Security
- **Symlink-safe writes (`src/safe-fs.ts`)**: In v0.2.0 a repository could ship `public/llms.txt` as a dangling symlink and `wis aeo-init` would create the link target outside the project, with content partly controlled by `wis.config.json`. `wis aeo-init`, `wis sitemap`, and `wis init` now refuse any target that resolves outside the project root (in-project links such as `CLAUDE.md -> AGENTS.md` are still followed). The topic ledger, the receipt ledger, and the dashboard refuse every symbolic link. `isPathInsideRoot` resolves dangling symlinks, all targets are validated before the first file is written, and writes open with `O_NOFOLLOW` where the platform has it.
- **Config symlinks**: A `wis.config.json` that is a symbolic link to a file outside its directory is rejected before parsing, so a JSON parse error can no longer quote the start of an unrelated file.
- **`--fix` never follows symlinks**: `wis gate --fix` rewrote prose files reached through a symlinked file or directory, including targets outside the repository. Those files are still reported but are no longer modified.
- **Contained reads for the SEO audit and MCP tools**: Page discovery and the MCP `wis_gate` and `wis_dashboard` tools skip files and directories whose real path leaves the project root, so a symlink can no longer pull titles, headings, or matched text from elsewhere on disk into tool output. `runQualityGates` gained a `containRoot` option for this.
- **SSRF screen gaps closed (`validateVerifyTargetUrl`)**: v0.2.0 allowed `metadata.google.internal.` (trailing dot), the AWS and GCP IPv6 metadata addresses, most of `fe80::/10`, the unspecified address `::`, IPv4-compatible and NAT64 forms of `169.254.169.254`, the Azure WireServer address, and the `instance-data` alias. All are now refused, and IP parsing is done on expanded IPv4 and IPv6 values instead of string prefixes.
- **DNS answers are screened before every hop**: `safeFetchText` and `verifyLiveSite` resolve each hostname (initial URL and every redirect target) and refuse it when any answer is link-local or a metadata address. Custom `fetchImpl` callers can pass `lookupImpl` to opt in.
- **URLs with credentials are rejected**: `https://user:pass@host` is refused with a message that does not repeat the secret, so credentials cannot end up in `.wis/receipts.jsonl` or the dashboard.
- **MCP `wis_dashboard` output path**: `outPath` must end in `.html` or `.htm`, so a wrong argument cannot replace `package.json` or a source file with dashboard markup.
- **Link checker containment**: `../` hrefs are no longer tested for existence outside the project root.

### Fixed
- **MCP server crash on valid JSON that is not an object**: A line holding `null`, a number, or a string threw inside the dispatcher and ended the process. Such input now gets a `-32600` reply and the server keeps running. Messages without a string `method`, with a non-scalar `id`, and empty batches also get `-32600`.
- **`wis gate --staged` passed without checking anything in two cases**: When the site directory was a sub-directory of the git repository, staged paths resolved to files that do not exist and the gate reported 0 files and exit 0. File names with spaces, quotes, or non-ASCII characters were skipped for the same reason. The command now uses `git diff --relative -z`.
- **`--fix` rewrote line endings and hard breaks**: Every prose line was right-trimmed, which removed Markdown hard breaks (two trailing spaces) across the file and left CRLF files with mixed line endings. Lines keep their original trailing whitespace and line ending, and untouched lines are returned byte for byte.
- **Topic `--limit` could hide open topics**: The limit was applied before published and dismissed topics were filtered out, so closing the top items shrank or emptied the queue. The limit now counts open topics. `--limit 0`, negative, fractional, and non-numeric values are rejected instead of being ignored or passed to `slice`.
- **`wis verify` with a query string or fragment on the base URL**: The route was appended after the query (`https://host/?x=1/robots.txt`). Query strings are now rejected with a clear message, fragments are dropped, and a base path is kept as the route prefix.
- **`robots.txt` grouping (RFC 9309)**: Rules leaked between groups that were not separated by a blank line, and a blank line between `User-agent` and its rules dropped the rules. A training crawler with `Allow: /` could be reported as blocked.
- **False `broken_local_link` errors for dynamic routes**: Links to pages served by `/blog/[slug]`, `/docs/[...path]`, or `/[[lang]]/about` are matched against the route template. `/about/index.html` and percent-encoded hrefs also resolve to their routes.
- **Sitemap and `llms.txt` content**: Dynamic route templates (`/blog/[slug]`) and static `/404` and `/500` pages were listed as real URLs, canonicals on another origin were copied into the sitemap, and spaces and non-ASCII characters were not percent-encoded. Sorting no longer depends on the machine locale. Multi-line titles and descriptions can no longer break out of their Markdown line.
- **SvelteKit discovery regression from v0.2.0**: Any project with a `routes/` or `src/routes/` folder was treated as SvelteKit, which hid React Router and similar pages from the audit. The `+page` rule now applies only when a Svelte config or a `+page` / `+layout` file is present. Layout-reset pages (`+page@.svelte`) are discovered.
- **Quality gate skipped Astro and Svelte sources**: `.astro`, `.svelte`, `.svx`, and `.vue` files were audited for SEO but never reached the copy or design gates. They are now scanned, with script and style blocks and Astro frontmatter excluded from the copy gate and line numbers preserved. The clickable-element check understands `on:click`, `@click`, and `v-on:click`.
- **Retired default model**: The Anthropic connector defaulted to a model alias that is no longer served. The default is now `claude-sonnet-5-5` (`DEFAULT_ANTHROPIC_MODEL`).
- **Clarity session count**: `totalSessions` was the number of metric blocks in the response. It is now the sum of `totalSessionCount` in the `Traffic` metric, with per-URL `topPages`.

### Added
- **MCP protocol accuracy**: `initialize` negotiates `2024-11-05`, `2025-03-26`, and `2025-06-18`. Tools carry `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`). Unknown tools return `-32602` as the MCP specification requires (previously `-32601`), failures inside a tool return `isError: true` results instead of `-32603`, JSON-RPC batch arrays are answered, and the tail of an oversized newline-delimited message is discarded instead of being parsed as a new message. `handleJsonRpcPayload` is exported for programmatic hosts.
- **Strict CLI option parsing**: Unknown options, options missing a value, values on boolean options, and `--staged` combined with explicit paths stop the run with exit code 2. `wis --help` lists the options for each command and the exit codes.
- **`wis verify --no-record`**: Runs the checks without appending a receipt. Recording stays the default.
- **New audit findings**: `robots_cite_crawlers_blocked` (error) when a citation or search crawler is shut out of the whole site by its own group or the `*` group, with a `blockedCiteCrawlers` list in the report, and `canonical_origin_mismatch` (one warning per audit) when canonicals point at a different origin than `siteUrl`. Pages expose `noindex`.
- **`selectIndexablePages` and `collectSitemapUrls`**: Shared selection used by `sitemap.xml`, `llms.txt`, and `llms-full.txt`. `wis sitemap` prints each page it left out and why, and `writeSitemapXml` returns the list as `excluded`.
- **Connector HTTP options**: Live connectors accept `{ fetchImpl, timeoutMs }`, apply a 20 second timeout through `connectorFetch`, and are covered by mocked HTTP tests. IndexNow submits same-host URLs only (one off-host URL makes the service reject the batch). Firecrawl targets pass the same URL screen as the local crawler.
- **Clearer network errors**: Timeouts read `Request timed out after N ms.` and connection failures include the socket error code (for example `ECONNREFUSED`).
- **Config validation**: `siteUrl` must be a parseable `http(s)` URL without credentials, query string, or fragment, and `wis init --url` checks it before writing. Topic slugs passed to `--complete`, `--dismiss`, `markPublished`, `markDismissed`, and `updateTopicStatus` are validated before the ledger changes.
- **Default ignore list**: New configs ignore `.svelte-kit`, `.astro`, `.nuxt`, `.output`, `.vercel`, `.cache`, and `coverage` in addition to the previous folders (`DEFAULT_GATE_IGNORE_PATHS`).

### Changed
- **CI runs on Node 24 action runtimes**: `actions/checkout` and `actions/setup-node` move from `v4` (declared runtime `node20`) to `v7` (declared runtime `node24`), which removes the Node 20 deprecation annotation. `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24` was evaluated and left out: hosted runners already force Node 24, so the variable changes nothing and the annotation stays until the action versions change. The matrix adds Node 24, checkout no longer persists credentials, superseded runs are cancelled, and the job has a 15 minute timeout.
- **Version strings**: User-Agent headers for verification and crawling are built from `WIS_VERSION`.

### Upgrade Notes
- MCP clients that matched on `-32601` for unknown tools, or on `-32603` for tool failures, should read `-32602` and `result.isError` instead.
- Scripts that passed unsupported flags to `wis` now get exit code 2.
- A `siteUrl` with a query string, fragment, or credentials in `wis.config.json` is now a validation error.
- `RobotsPolicyAudit.blockedTrainCrawlers` now counts crawlers blocked through the `*` group, and blocked citation crawlers move from `missingCiteAllows` to `blockedCiteCrawlers`.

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
