import type { WisConfig } from '../config.js';
import { AnthropicLlmConnector } from './anthropic.js';
import { BingIndexNowConnector } from './bing-indexnow.js';
import { ClarityConnector } from './clarity.js';
import { FirecrawlConnector } from './firecrawl.js';
import { Ga4Connector } from './ga4.js';
import { GscConnector } from './gsc.js';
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
  env: NodeJS.ProcessEnv = process.env
): ConnectorBundle {
  const searchConsole =
    config.connectors.searchConsole === 'gsc'
      ? new GscConnector(env)
      : new LocalSearchConsoleConnector();

  const analytics =
    config.connectors.analytics === 'ga4'
      ? new Ga4Connector(env)
      : config.connectors.analytics === 'clarity'
        ? new ClarityConnector(env)
        : new LocalAnalyticsConnector();

  const indexing =
    config.connectors.indexing === 'bing-indexnow'
      ? new BingIndexNowConnector(env)
      : new LocalIndexingConnector();

  const crawler =
    config.connectors.crawler === 'firecrawl'
      ? new FirecrawlConnector(env)
      : new LocalCrawlerConnector();

  const llm =
    config.connectors.llm === 'anthropic'
      ? new AnthropicLlmConnector(env)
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
