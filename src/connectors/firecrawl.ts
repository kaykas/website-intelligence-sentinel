import type { ConnectorHealth, CrawledPage, CrawlerConnector } from './types.js';
import { LocalCrawlerConnector } from './mock.js';

export class FirecrawlConnector implements CrawlerConnector {
  readonly id = 'firecrawl';
  private readonly env: NodeJS.ProcessEnv;
  private readonly fallback = new LocalCrawlerConnector();

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.env = env;
  }

  status(): ConnectorHealth {
    const required = ['WIS_FIRECRAWL_API_KEY'];
    const missing = required.filter((k) => !this.env[k]?.trim());
    return {
      id: this.id,
      kind: 'crawler',
      mode: missing.length === 0 ? 'live' : 'unconfigured',
      requiredEnvVars: required,
      missingEnvVars: missing,
      message:
        missing.length === 0
          ? 'Firecrawl API configured via WIS_FIRECRAWL_API_KEY.'
          : 'Set WIS_FIRECRAWL_API_KEY for Firecrawl scraping; falling back to local fetch.',
    };
  }

  async scrapeUrl(url: string): Promise<CrawledPage> {
    if (this.status().mode !== 'live') {
      return this.fallback.scrapeUrl(url);
    }

    const response = await fetch('https://api.firecrawl.dev/v1/scrape', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.env.WIS_FIRECRAWL_API_KEY!.trim()}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ url, formats: ['markdown'] }),
    });

    if (!response.ok) {
      throw new Error(`Firecrawl API returned HTTP ${response.status}`);
    }

    const body = (await response.json()) as {
      data?: { markdown?: string; metadata?: { title?: string; statusCode?: number } };
    };

    return {
      url,
      status: body.data?.metadata?.statusCode ?? 200,
      title: body.data?.metadata?.title,
      markdown: body.data?.markdown ?? '',
    };
  }
}
