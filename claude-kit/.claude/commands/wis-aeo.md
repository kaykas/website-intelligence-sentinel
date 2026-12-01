Audit and initialize AEO/GEO substrate files for AI citation engines and search crawlers.

Steps:
1. Invoke `wis_aeo_check` via MCP (or run `npx --no-install wis audit --json`).
2. Check `public/llms.txt`, `public/llms-full.txt`, train-vs-cite `public/robots.txt`, and JSON-LD structured data coverage.
3. If required AEO files are missing, run `npx --no-install wis aeo-init` (or `npx --no-install wis aeo-init --dry-run` first to review generated content).
4. Run `wis_gate` on generated files to confirm clean prose and formatting.
