Verify a live or preview deployment URL and log an honest LaneResultV1 receipt.

Steps:
1. Ask for the live or preview URL if not already provided in `wis.config.json`.
2. Invoke `wis_verify` via MCP with `record: true` (or run `npx --no-install wis verify <url> --json`, which records a receipt by default; add `--no-record` for a read-only check). Pass the base URL without a query string or embedded credentials.
3. Report every check: HTTP status, title, meta description, canonical tag and same-origin canonical chain/loop checks, `robots.txt`, `llms.txt`, synthetic soft-404 probe (confirming nonexistent paths return 404 or 410), and error-page markers. Optionally pass `--user-agent` (or `userAgent` via MCP) to test a specific crawler user-agent at the CDN/WAF.
4. Only report completion as `CLOSED_VERIFIED` when every check passes. If any check fails, report `FIXED_UNVERIFIED` or `BLOCKED` with exact failing URLs and reasons.
