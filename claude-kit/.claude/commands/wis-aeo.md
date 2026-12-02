Audit and initialize AEO/GEO substrate files for AI citation engines and search crawlers.

Steps:
1. Invoke `wis_aeo_check` via MCP (or run `npx --no-install wis audit --json`).
2. Check `public/llms.txt`, `public/llms-full.txt`, train-vs-cite `public/robots.txt`, `public/sitemap.xml`, and JSON-LD structured data coverage. Treat `robots_cite_crawlers_blocked` as the first fix: it means a citation or search crawler is shut out of the whole site.
3. If required AEO or sitemap files are missing, invoke `wis_aeo_init` via MCP with `includeSitemap: true` (use `dryRun: true` first to preview), or run `npx --no-install wis aeo-init --with-sitemap` from the terminal. Dynamic route templates, `noindex` pages, and pages canonicalized to another origin are left out of the generated files on purpose.
4. Run `wis_gate` on generated files to confirm clean prose and formatting.
