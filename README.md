# Website Intelligence Sentinel (WIS)

Open-source protocols, CLI, and MCP server for auditing technical SEO, setting up AEO/GEO crawler and `llms.txt` files, prioritizing content topics, blocking AI copy and visual tells, and verifying live deploys.

WIS runs locally with zero paid API keys. Plug in external analytics or search APIs through environment variables when you want live data, or start immediately with local files and CSV exports.

## 5-Minute Quickstart

Requires Node.js 20 or newer.

### 1. Install and build

```bash
git clone https://github.com/kaykas/website-intelligence-sentinel.git wis-oss
cd wis-oss
npm install
npm run build
```

### 2. Try it on the included sample studio site

```bash
node bin/wis.mjs audit --dir examples/studio-site
node bin/wis.mjs topics --dir examples/studio-site --gsc examples/studio-site/sample-gsc.csv
node bin/wis.mjs gate examples/studio-site
node bin/wis.mjs dashboard --dir examples/studio-site --gsc examples/studio-site/sample-gsc.csv
```

Open `examples/studio-site/wis-dashboard.html` in a browser to inspect the static report.

![Website Intelligence Sentinel static health dashboard](docs/assets/wis-dashboard-preview.png)

### 3. Add WIS to your own website with Claude Code

From your website repository root, install `wis-oss` directly from GitHub (avoiding the unrelated legacy `wis` npm package) and initialize the Claude Code kit:

```bash
npm install -D github:kaykas/website-intelligence-sentinel
npx --no-install wis init --name "Acme Studio" --url "https://example.com" --claude
```

While testing from a local checkout, install the local directory directly: `npm install -D /path/to/wis-oss`.

This creates (or appends to):

- `wis.config.json`: site paths, routes, crawler split, connector settings, and gate rules
- `.gitignore`: ensures `.wis/` and `wis-dashboard.html` stay untracked
- `CLAUDE.md`: project operating rules for Claude Code (appends a WIS section if `CLAUDE.md` already exists)
- `.claude/commands/wis-*.md`: slash commands (`/wis-audit`, `/wis-topics`, `/wis-gate`, `/wis-aeo`, `/wis-verify`, `/wis-dashboard`)
- `.mcp.json`: stdio MCP configuration so Claude Code can invoke WIS tools directly (merges `mcpServers.wis` into any existing `.mcp.json`)

Read the full walkthrough in [docs/CLAUDE-WORKFLOW.md](docs/CLAUDE-WORKFLOW.md).

## Core Protocols

| Protocol | CLI command | MCP tool | What it checks or produces |
| --- | --- | --- | --- |
| Technical SEO Audit | `wis audit` | `wis_audit` | Page titles, meta descriptions, absolute same-origin canonicals, H1 hierarchy, broken local `<a>` / `<Link>` / Markdown links (dynamic routes such as `/blog/[slug]` are matched), sitemap, and `robots.txt` across Next.js, Astro, SvelteKit, and static HTML. |
| AEO, GEO, and Sitemap Substrate | `wis aeo-init` / `wis sitemap` | `wis_aeo_check` / `wis_aeo_init` | Audits and generates `llms.txt`, `llms-full.txt`, train-vs-cite `robots.txt`, `sitemap.xml` (`--with-sitemap`), and JSON-LD detection. Reads `robots.txt` groups per RFC 9309 and reports blocked citation crawlers as errors. Generated indexes leave out dynamic route templates, `noindex` pages, and pages canonicalized to another origin. |
| Topic Discovery | `wis topics` | `wis_topics` | Inventories existing pages, scores striking-distance queries, low-CTR snippets, and missing clusters, and tracks topic status (`--complete`, `--dismiss`). |
| Anti-AI Quality Gates | `wis gate` | `wis_gate` | Fail-closed scanner for 34+ AI writing tells (with prose-only `--fix` and git pre-commit `--staged` mode) and 20 deterministic UI/CSS/accessibility design tells across Markdown, HTML, JSX/TSX, Astro, Svelte, mdsvex, and Vue files. |
| Post-Deploy Verification | `wis verify <url>` | `wis_verify` | Checks HTTP 200, metadata, same-origin canonical chains and loops, `robots.txt`, `llms.txt`, synthetic soft-404 handling (404/410 on nonexistent paths), error-page markers, and optional `--user-agent` overrides with redirect-safe and DNS-screened SSRF protection, writing honest `LaneResultV1` receipts (`--no-record` skips the receipt). |
| Static Health Dashboard | `wis dashboard` | `wis_dashboard` | Renders a self-contained `wis-dashboard.html` report that itself passes `wis gate` with zero findings. |

## CLI Conventions

- Exit code `0` means success, `1` means a failed gate, a failed verification, or a runtime error, and `2` means a usage error.
- Unknown options and options missing their value stop the run with exit code `2`. A mistyped flag such as `--stagd` never falls back to a different check.
- `wis gate --staged` checks staged files under `--dir` only, so it works when the site lives in a sub-directory of a larger repository. It reads the working-tree copy of each staged file and cannot be combined with explicit paths.
- `wis verify` records a receipt by default. Pass `--no-record` for a read-only check. Base URLs with a query string or embedded credentials are rejected so secrets never reach `.wis/receipts.jsonl`.
- Run `wis --help` for the full option list per command.

## Safety Model

WIS is built to run inside repositories you did not write, including through an MCP client:

- **Outbound requests.** `wis verify` and the local crawler only speak `http:` and `https:`, follow at most 5 redirects with every hop validated first, cap response bodies at 2 MB, and refuse link-local and cloud metadata targets by literal address, by hostname, and by DNS answer.
- **File writes.** Project files (`llms.txt`, `robots.txt`, `sitemap.xml`, and everything `wis init` creates) must resolve inside the project root, so a symbolic link that points outside it is refused. The dashboard, the topic ledger, and the receipt ledger are never written through any symbolic link.
- **File reads.** The SEO audit and every MCP tool skip files and folders that resolve outside the project root through symbolic links.
- **MCP arguments.** `dir`, `paths`, `outPath`, `publicDir`, and `gscCsvPath` must stay inside the server root. `outPath` must be an `.html` file.

Details and reporting instructions live in [SECURITY.md](SECURITY.md).

## Honest Receipts (`LaneResultV1`)

Every recorded protocol run appends an immutable JSON line to `.wis/receipts.jsonl` using the 8-state contract:

`PROPOSED` -> `SCOPED` -> `APPLIED` -> `DEPLOYED` -> `FIXED_UNVERIFIED` -> `CLOSED_VERIFIED` (or `REVERTED` / `BLOCKED`).

A change is only marked `CLOSED_VERIFIED` when verification checks pass against real evidence. Local edits without external checks never claim live completion.

## Documentation

- [Changelog](CHANGELOG.md)
- [Architecture Spec](docs/V0.1-SPEC.md)
- [Claude Code and MCP Workflow](docs/CLAUDE-WORKFLOW.md)
- [Connector SPI and Environment Variables](docs/CONNECTORS.md)
- [Contributing Guidelines](CONTRIBUTING.md)
- [Security Policy](SECURITY.md)

## Acknowledgments and Related Projects

WIS builds on ideas, audit patterns, and connector workflows inspired by several open-source projects in the SEO, AEO/GEO, and frontend quality ecosystem:

- [SEOmator (`seo-skills/seo-audit-skill`)](https://github.com/seo-skills/seo-audit-skill) for technical SEO audit structure and rule coverage.
- [GEO Optimizer (`Auriti-Labs/geo-optimizer-skill`)](https://github.com/Auriti-Labs/geo-optimizer-skill) for GEO/AEO scoring and `llms.txt` checks.
- [Claude-SEO (`AgriciDaniel/claude-seo`)](https://github.com/AgriciDaniel/claude-seo) for agentic SEO/GEO checks and AI crawler matrices.
- [Impeccable (`pbakaus/impeccable`)](https://github.com/pbakaus/impeccable), [UIZZE (`uizze/uizze`)](https://github.com/uizze/uizze), and [Vercel Web Interface Guidelines (`vercel-labs/web-interface-guidelines`)](https://github.com/vercel-labs/web-interface-guidelines) for deterministic UI, CSS, and accessibility quality rules.
- [Firecrawl (`firecrawl/firecrawl`)](https://github.com/firecrawl/firecrawl) for optional live site crawling via the crawler connector.

## License

MIT. See [LICENSE](LICENSE).
