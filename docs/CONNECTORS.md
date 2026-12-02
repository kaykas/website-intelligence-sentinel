# WIS Connectors Guide

Every external data source in WIS sits behind a typed Service Provider Interface (SPI) in `src/connectors/types.ts`. By default, all five capabilities run in zero-key `mock` mode so you can audit sites, parse CSV exports, run quality gates, verify live URLs, and build dashboards without creating any external accounts.

## Built-In Connectors

| Capability | Config key (`wis.config.json`) | Supported values | Required env vars for live mode |
| --- | --- | --- | --- |
| Search Console | `connectors.searchConsole` | `mock`, `gsc` | `WIS_GSC_SITE_URL`, `WIS_GSC_ACCESS_TOKEN` |
| Analytics | `connectors.analytics` | `mock`, `ga4`, `clarity` | GA4: `WIS_GA4_PROPERTY_ID`, `WIS_GA4_ACCESS_TOKEN`; Clarity: `WIS_CLARITY_PROJECT_ID`, `WIS_CLARITY_API_TOKEN` |
| Indexing | `connectors.indexing` | `mock`, `bing-indexnow` | `WIS_INDEXNOW_KEY` (optional `WIS_INDEXNOW_KEY_LOCATION`) |
| Crawler | `connectors.crawler` | `mock`, `firecrawl` | `WIS_FIRECRAWL_API_KEY` |
| LLM | `connectors.llm` | `mock`, `anthropic` | `WIS_ANTHROPIC_API_KEY` (optional `WIS_LLM_MODEL`) |

## Configuring Live Connectors

1. Copy `.env.example` to `.env` (already listed in `.gitignore`).
2. Populate only the variables you need. Never commit `.env` or place API keys inside `wis.config.json`.
3. Update the matching provider name in `wis.config.json`:

```json
{
  "connectors": {
    "searchConsole": "gsc",
    "analytics": "ga4",
    "indexing": "bing-indexnow",
    "crawler": "mock",
    "llm": "mock"
  }
}
```

4. Load environment variables in your shell before running WIS:

```bash
set -a
source .env
set +a
npx --no-install wis topics --dir .
```

If a configured connector is missing its environment variables, `connector.status()` reports `mode: "unconfigured"` along with the exact missing variable names, and local commands continue gracefully without crashing.

## Live Connector Behavior

- **Timeouts.** Every live connector request is cut off after 20 seconds with an error that names the provider. Pass `{ timeoutMs }` as the second constructor argument (or the third argument of `createConnectors`) to change it.
- **IndexNow.** Only URLs on the same host as `siteUrl` are submitted, duplicates are collapsed, and a batch is capped at 10,000 URLs. IndexNow rejects a whole batch when one URL is off-host, so WIS filters first and reports how many URLs it skipped.
- **Microsoft Clarity.** `totalSessions` is the sum of `totalSessionCount` in the `Traffic` metric, and `topPages` lists sessions per URL. The Data Export API serves 1 to 3 days, so the window is clamped to that range.
- **Firecrawl.** Target URLs pass the same scheme, credential, and metadata-host checks as the local crawler before they are sent to the API.
- **Anthropic.** The default model is `claude-sonnet-5-5`. Set `WIS_LLM_MODEL` to use a different model ID.

## Zero-Key Google Search Console Workflow (CSV)

You do not need OAuth or service-account credentials to feed real Search Console data into `wis topics` or `wis dashboard`:

1. Open Google Search Console -> Performance -> Search Results.
2. Export queries as CSV (`Queries.csv`).
3. Run:

```bash
npx --no-install wis topics --dir . --gsc ./Queries.csv
npx --no-install wis dashboard --dir . --gsc ./Queries.csv
```

The built-in CSV parser accepts standard GSC columns (`Query`/`Top queries`, optional `Page`/`URL`, `Clicks`, `Impressions`, `CTR`, and `Position`).

## Building a Custom Connector

To add a new provider (for example, Plausible Analytics or an OpenAI-compatible endpoint):

1. Implement the matching interface from `src/connectors/types.ts` (for example, `AnalyticsConnector`).
2. Read credentials only from an injected `env: NodeJS.ProcessEnv` object in the constructor so unit tests stay deterministic. Accept `ConnectorHttpOptions` as the second constructor argument and send requests through `connectorFetch` from `src/connectors/http.ts`, which applies the timeout and lets tests inject `fetchImpl`.
3. Implement `status(): ConnectorHealth` returning `mode: "live"` when required env vars exist and `mode: "unconfigured"` when absent.
4. Register the new provider ID in `src/config.ts` and `src/connectors/index.ts`.
5. Add unit tests covering both unconfigured fallback behavior and mocked HTTP responses.
