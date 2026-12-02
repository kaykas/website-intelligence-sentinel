import type { ConnectorHealth, SearchConsoleConnector, SearchQueryRow } from './types.js';
import { connectorFetch, type ConnectorHttpOptions } from './http.js';
import { LocalSearchConsoleConnector } from './mock.js';

export class GscConnector implements SearchConsoleConnector {
  readonly id = 'gsc';
  private readonly env: NodeJS.ProcessEnv;
  private readonly http: ConnectorHttpOptions;
  private readonly fallback = new LocalSearchConsoleConnector();

  constructor(env: NodeJS.ProcessEnv = process.env, http: ConnectorHttpOptions = {}) {
    this.env = env;
    this.http = http;
  }

  status(): ConnectorHealth {
    const required = ['WIS_GSC_SITE_URL', 'WIS_GSC_ACCESS_TOKEN'];
    const missing = required.filter((k) => !this.env[k]?.trim());
    return {
      id: this.id,
      kind: 'searchConsole',
      mode: missing.length === 0 ? 'live' : 'unconfigured',
      requiredEnvVars: required,
      missingEnvVars: missing,
      message:
        missing.length === 0
          ? 'Google Search Console API configured via environment variables.'
          : `Missing ${missing.join(', ')}; set env vars or pass --gsc <csv> for local mode.`,
    };
  }

  async fetchQueries(options: {
    siteUrl: string;
    days?: number;
    rowLimit?: number;
    csvPath?: string;
  }): Promise<SearchQueryRow[]> {
    if (options.csvPath) {
      return this.fallback.fetchQueries(options);
    }

    const health = this.status();
    if (health.mode !== 'live') {
      return [];
    }

    const property = encodeURIComponent(this.env.WIS_GSC_SITE_URL!.trim());
    const token = this.env.WIS_GSC_ACCESS_TOKEN!.trim();
    const days = options.days ?? 28;
    const end = new Date();
    const start = new Date(end.getTime() - days * 86_400_000);
    const fmt = (d: Date) => d.toISOString().slice(0, 10);

    const response = await connectorFetch(
      'GSC API',
      `https://www.googleapis.com/webmasters/v3/sites/${property}/searchAnalytics/query`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          startDate: fmt(start),
          endDate: fmt(end),
          dimensions: ['query', 'page'],
          rowLimit: options.rowLimit ?? 100,
        }),
      },
      this.http
    );

    if (!response.ok) {
      throw new Error(`GSC API returned HTTP ${response.status}`);
    }

    const data = (await response.json()) as {
      rows?: Array<{
        keys?: string[];
        clicks?: number;
        impressions?: number;
        ctr?: number;
        position?: number;
      }>;
    };

    return (data.rows ?? []).map((row) => ({
      query: row.keys?.[0] ?? '',
      page: row.keys?.[1],
      clicks: row.clicks ?? 0,
      impressions: row.impressions ?? 0,
      ctr: row.ctr ?? 0,
      position: row.position ?? 0,
    }));
  }
}
