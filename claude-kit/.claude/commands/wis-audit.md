Run a technical SEO and AEO/GEO audit on the current repository.

Steps:
1. Invoke the `wis_audit` MCP tool (or run `npx --no-install wis audit --json` in the repository root).
2. Summarize the Technical SEO score, AEO/GEO score, pages scanned, and every `error` or `warning` finding.
3. Propose the single highest-impact fix first and list the exact files you intend to edit before modifying anything.
4. After applying an approved fix, re-run `wis_audit` and `wis_gate` to verify improvement.
