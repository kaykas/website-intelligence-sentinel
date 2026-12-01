Run the fail-closed WIS anti-AI copy and design-tells gate on modified files or the entire site.

Steps:
1. Invoke `wis_gate` via MCP (or run `npx --no-install wis gate --json`).
2. If any copy or design findings fire, list exact file paths, line numbers, rule codes, and fixes.
3. Rewrite flagged copy into plain, active human prose and replace flagged visual patterns with clean semantic markup and solid styling.
4. Re-run `wis_gate` until it reports `pass: true` with zero findings.
