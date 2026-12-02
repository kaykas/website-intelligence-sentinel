Build the self-contained static WIS health dashboard for this website.

Steps:
1. Invoke `wis_dashboard` via MCP (or run `npx --no-install wis dashboard`). When passing `outPath`, use an `.html` file inside the project.
2. Run `wis_gate` on the generated `wis-dashboard.html` to confirm zero copy or design tells.
3. Report the output path and highlight SEO score, AEO score, quality gate status, open topic count, and verified receipt count.
