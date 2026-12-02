Audit and initialize AEO/GEO substrate files for AI citation engines and search crawlers.

Steps:
1. Invoke `wis_aeo_check` via MCP (or run `npx --no-install wis audit --json`).
2. Check `public/llms.txt`, `public/llms-full.txt`, train-vs-cite `public/robots.txt`, `public/sitemap.xml`, and JSON-LD structured data coverage.
3. If required AEO or sitemap files are missing, invoke `wis_aeo_init` via MCP with `includeSitemap: true` (use `dryRun: true` first to preview), or run `npx --no-install wis aeo-init --with-sitemap` from the terminal.
4. Run `wis_gate` on generated files to confirm clean prose and formatting.
