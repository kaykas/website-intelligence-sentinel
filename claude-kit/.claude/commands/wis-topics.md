Discover prioritized content and search topic opportunities for this website.

Steps:
1. Ask if a Google Search Console CSV export is available in the workspace (or check for `*.csv` exports).
2. Invoke `wis_topics` via MCP (passing `gscCsvPath` if available) or run `npx --no-install wis topics --json`.
3. Present the top 5 opportunities grouped by category (`striking-distance`, `low-ctr`, `uncovered-query`, `cluster-gap`) with priority scores, slugs, and target routes.
4. Recommend one concrete page update or new page brief to draft next. After shipping or rejecting an item, record its state via `wis_topics` (`markPublished` or `markDismissed`) or `npx --no-install wis topics --complete <slug>`, using the exact slug from the report.
