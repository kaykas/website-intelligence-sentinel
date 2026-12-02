import type { WisConfig } from '../config.js';
import { AnthropicLlmConnector, DEFAULT_ANTHROPIC_MODEL } from './anthropic.js';
import { BingIndexNowConnector } from './bing-indexnow.js';
import { ClarityConnector, parseClarityTraffic } from './clarity.js';
import { FirecrawlConnector } from './firecrawl.js';
import { Ga4Connector } from './ga4.js';
import { GscConnector } from './gsc.js';
import type { ConnectorHttpOptions } from './http.js';
import {
  LocalAnalyticsConnector,
  LocalCrawlerConnector,
  LocalIndexingConnector,
  LocalLlmConnector,
  LocalSearchConsoleConnector,
} from './mock.js';
import type { ConnectorBundle, ConnectorHealth } from './types.js';

export * from './types.js';
export { parseGscCsv } from './mock.js';
export { connectorFetch, DEFAULT_CONNECTOR_TIMEOUT_MS, type ConnectorHttpOptions } from './http.js';
export { DEFAULT_ANTHROPIC_MODEL, parseClarityTraffic };
export {
  LocalSearchConsoleConnector,
  LocalAnalyticsConnector,
  LocalIndexingConnector,
  LocalCrawlerConnector,
  LocalLlmConnector,
  GscConnector,
  BingIndexNowConnector,
  Ga4Connector,
  ClarityConnector,
  FirecrawlConnector,
  AnthropicLlmConnector,
};

export function createConnectors(
  config: WisConfig,
  env: NodeJS.ProcessEnv = process.env,
  http: ConnectorHttpOptions = {}
): ConnectorBundle {
  const searchConsole =
    config.connectors.searchConsole === 'gsc'
      ? new GscConnector(env, http)
      : new LocalSearchConsoleConnector();

  const analytics =
    config.connectors.analytics === 'ga4'
      ? new Ga4Connector(env, http)
      : config.connectors.analytics === 'clarity'
        ? new ClarityConnector(env, http)
        : new LocalAnalyticsConnector();

  const indexing =
    config.connectors.indexing === 'bing-indexnow'
      ? new BingIndexNowConnector(env, http)
      : new LocalIndexingConnector();

  const crawler =
    config.connectors.crawler === 'firecrawl'
      ? new FirecrawlConnector(env, http)
      : new LocalCrawlerConnector();

  const llm =
    config.connectors.llm === 'anthropic'
      ? new AnthropicLlmConnector(env, http)
      : new LocalLlmConnector();

  return {
    searchConsole,
    analytics,
    indexing,
    crawler,
    llm,
    statuses(): ConnectorHealth[] {
      return [
        searchConsole.status(),
        analytics.status(),
        indexing.status(),
        crawler.status(),
        llm.status(),
      ];
    },
  };
}
