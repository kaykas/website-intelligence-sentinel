# Building and Optimizing a Website with Claude Code + WIS

This guide walks through using Website Intelligence Sentinel (WIS) alongside Claude Code while designing and building a website. No paid SEO tools or external API keys are required.

## 1. Install the Claude Code Kit in Your Site Repo

Inside your website repository, install `wis-oss` directly from GitHub (this avoids colliding with the unrelated `wis` package on npm) and run `init`:

```bash
npm install -D github:kaykas/website-intelligence-sentinel
npx --no-install wis init --name "Acme Studio" --url "https://example.com" --claude
```

If you are installing from a local checkout, run `npm install -D /path/to/wis-oss` first.

Check that these files were created or updated:

- `wis.config.json`: tells WIS where your source pages (`contentDirs`) and static assets (`publicDir`) live.
- `.gitignore`: ignores `.wis/` and `wis-dashboard.html` automatically.
- `CLAUDE.md`: instructs Claude Code to run audits, obey quality gates, and verify live URLs honestly (if `CLAUDE.md` already exists, WIS appends a `# Website Intelligence Sentinel (WIS)` section without overwriting your existing notes).
- `.claude/commands/wis-*.md`: slash commands available directly in Claude Code.
- `.mcp.json`: connects Claude Code to the `wis mcp` stdio server (if `.mcp.json` already exists, WIS merges `mcpServers.wis` without overwriting your other MCP servers).

If your pages live in a specific folder such as `app/`, `src/app/`, `pages/`, `src/pages/`, or `src/routes/`, update `contentDirs` in `wis.config.json` as needed.

## 2. Run Your First Baseline Audit

Open Claude Code in your repository and run:

```text
/wis-audit
```

Claude calls the `wis_audit` MCP tool and reports:

- Your Technical SEO score (missing titles, descriptions, canonicals, heading skips, broken local links, sitemap)
- Your AEO/GEO readiness score (`llms.txt`, `llms-full.txt`, train-vs-cite `robots.txt`, JSON-LD)
- The single highest-impact fix to tackle first

## 3. Generate AEO Files (`llms.txt` and `robots.txt`)

Run:

```text
/wis-aeo
```

Or directly from your terminal (add `--with-sitemap` to generate `public/sitemap.xml` at the same time, or run `npx --no-install wis sitemap` standalone):

```bash
npx --no-install wis aeo-init --with-sitemap
```

WIS scaffolds (via CLI or the `wis_aeo_init` MCP tool):

- `public/llms.txt`: concise Markdown directory for AI answer engines
- `public/llms-full.txt`: complete page and heading outline
- `public/robots.txt`: blocks AI training crawlers (`GPTBot`, `ClaudeBot`, `CCBot`, etc.) while allowing AI citation and search crawlers (`OAI-SearchBot`, `Claude-SearchBot`, `PerplexityBot`, `Googlebot`, `Bingbot`)
- `public/sitemap.xml`: canonical XML sitemap built from discovered routes (when `--with-sitemap` or `wis sitemap` is used)

## 4. Keep Copy and Visual Craft Clean with `/wis-gate`

After Claude drafts a new landing page, blog post, or React component, run:

```text
/wis-gate
```

WIS checks both prose and markup deterministically:

- **Copy gate**: flags 34+ AI writing tells, filler openers, and em-dash punctuation. Run `npx --no-install wis gate --fix` to scrub deterministic copy tells in plain prose inside Markdown and text files (`.md`, `.mdx`, `.txt` only; `--fix` never modifies `.tsx`, `.jsx`, `.html`, `.css`, or code blocks, YAML frontmatter, URLs, or HTML tag attributes), then polish the wording by hand.
- **Design-tells gate**: catches stacked uppercase eyebrow kickers, mechanical `STEP 01` badges, thick left-border accent rails, mid-headline color spans, unearned blur glassmorphism, generic indigo/violet gradients, pulsing status dots, `transition: all`, missing `focus-visible` outlines, clickable `<div>` elements, and inert `href="#"` links.

Do not commit until `/wis-gate` passes with zero findings. You can also wire `npx --no-install wis gate --staged` into `.git/hooks/pre-commit` to check only staged files before every commit.

## 5. Find What to Write Next with `/wis-topics`

When you want to plan new pages or improve existing ones:

1. Optional: export a CSV from Google Search Console (`sample-gsc.csv`).
2. Run `/wis-topics` in Claude Code (or `npx --no-install wis topics --gsc ./Queries.csv`).

WIS ranks striking-distance queries, low-CTR pages, uncovered search terms, and missing evergreen clusters (FAQ, pricing/comparison, case studies), and tracks seen ideas in `.wis/topics-ledger.json` so you never repeat work. When a topic is shipped or rejected, mark it via `npx --no-install wis topics --complete <slug>` or `--dismiss <slug>` (or pass `markPublished` / `markDismissed` to `wis_topics`).

## 6. Verify Before Declaring Done

After pushing a preview or production build, run:

```text
/wis-verify https://your-preview-or-live-url.example
```

WIS fetches each route plus `/robots.txt` and `/llms.txt`, checks HTTP 200, metadata, and error-page markers, and appends a `LaneResultV1` receipt to `.wis/receipts.jsonl`.

## 7. Generate a Shareable Dashboard

Run `/wis-dashboard` (or `npx --no-install wis dashboard`) to generate `wis-dashboard.html`. Open it in any browser to review scores, open findings, topic priorities, connector modes, and verified receipts on one page.
