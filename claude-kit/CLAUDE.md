# Website Intelligence Sentinel (WIS) Project Instructions

This repository uses the Website Intelligence Sentinel (WIS) protocol suite to keep technical SEO, AEO/GEO readiness, content discovery, copy/design quality, and post-deploy verification deterministic.

## Core Operating Rules

1. Measure before editing. Run `/wis-audit` or call the `wis_audit` MCP tool before changing pages, metadata, or crawl policies.
2. Make one attributable improvement per cycle. Keep edits scoped to the target page or configuration files.
3. Run `/wis-gate` before every commit or publish. Never ship pages containing AI writing cliches, em-dashes, stacked uppercase eyebrows, thick left-border accent rails, unearned glassmorphism, or inert placeholder links.
4. Keep AEO substrate current. Update `public/llms.txt`, `public/llms-full.txt`, and `public/robots.txt` whenever core pages change.
5. Verify production honestly. A change is only complete (`CLOSED_VERIFIED`) after `/wis-verify` confirms live HTTP 200 responses, metadata, `robots.txt`, and `llms.txt` with zero error-page markers.

## Available Slash Commands

- `/wis-audit`: Audit local technical SEO and AEO/GEO substrate.
- `/wis-topics`: Discover prioritized content and SEO topic opportunities (optionally pass a GSC CSV path).
- `/wis-gate`: Run fail-closed anti-AI copy and design-tells checks.
- `/wis-aeo`: Audit and scaffold `llms.txt`, `llms-full.txt`, and train-vs-cite `robots.txt`.
- `/wis-verify`: Run live or preview URL verification and log a `LaneResultV1` receipt.
- `/wis-dashboard`: Generate a static `wis-dashboard.html` report.
