import { connectorFetch, type ConnectorHttpOptions } from './http.js';
import type { AnalyticsConnector, AnalyticsSummary, ConnectorHealth } from './types.js';

export class Ga4Connector implements AnalyticsConnector {
  readonly id = 'ga4';
  private readonly env: NodeJS.ProcessEnv;
  private readonly http: ConnectorHttpOptions;

  constructor(env: NodeJS.ProcessEnv = process.env, http: ConnectorHttpOptions = {}) {
    this.env = env;
    this.http = http;
  }

  status(): ConnectorHealth {
    const required = ['WIS_GA4_PROPERTY_ID', 'WIS_GA4_ACCESS_TOKEN'];
    const missing = required.filter((k) => !this.env[k]?.trim());
    return {
      id: this.id,
      kind: 'analytics',
      mode: missing.length === 0 ? 'live' : 'unconfigured',
      requiredEnvVars: required,
      missingEnvVars: missing,
      message:
        missing.length === 0
          ? 'Google Analytics 4 Data API configured via environment variables.'
          : `Missing ${missing.join(', ')}; GA4 connector is inactive until set.`,
    };
  }

  async fetchSummary(options: { siteUrl: string; days?: number }): Promise<AnalyticsSummary> {
    const days = options.days ?? 28;
    const health = this.status();
    if (health.mode !== 'live') {
      return {
        provider: this.id,
        windowDays: days,
        totalSessions: 0,
        topPages: [],
      };
    }

    const propertyId = this.env.WIS_GA4_PROPERTY_ID!.trim();
    const token = this.env.WIS_GA4_ACCESS_TOKEN!.trim();

    const response = await connectorFetch(
      'GA4 Data API',
      `https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}:runReport`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          dateRanges: [{ startDate: `${days}daysAgo`, endDate: 'today' }],
          dimensions: [{ name: 'pagePath' }],
          metrics: [{ name: 'sessions' }, { name: 'bounceRate' }],
          limit: 25,
        }),
      },
      this.http
    );

    if (!response.ok) {
      throw new Error(`GA4 Data API returned HTTP ${response.status}`);
    }

    const data = (await response.json()) as {
      rows?: Array<{
        dimensionValues?: Array<{ value?: string }>;
        metricValues?: Array<{ value?: string }>;
      }>;
    };

    const topPages = (data.rows ?? []).map((row) => ({
      path: row.dimensionValues?.[0]?.value ?? '/',
      sessions: Number(row.metricValues?.[0]?.value ?? 0),
      bounceRate: Number(row.metricValues?.[1]?.value ?? 0),
    }));

    return {
      provider: this.id,
      windowDays: days,
      totalSessions: topPages.reduce((sum, p) => sum + p.sessions, 0),
      topPages,
    };
  }
}
