Verify a live or preview deployment URL and log an honest LaneResultV1 receipt.

Steps:
1. Ask for the live or preview URL if not already provided in `wis.config.json`.
2. Invoke `wis_verify` via MCP with `record: true` (or run `npx --no-install wis verify <url> --json`, which records a receipt by default; add `--no-record` for a read-only check). Pass the base URL without a query string or embedded credentials.
3. Report every route check: HTTP status, title, meta description, canonical tag, `robots.txt`, `llms.txt`, and error-page markers.
4. Only report completion as `CLOSED_VERIFIED` when every check passes. If any check fails, report `FIXED_UNVERIFIED` or `BLOCKED` with exact failing URLs and reasons.
