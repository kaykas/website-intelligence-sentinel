import { connectorFetch, type ConnectorHttpOptions } from './http.js';
import type {
  AnalyticsConnector,
  AnalyticsPageMetric,
  AnalyticsSummary,
  ConnectorHealth,
} from './types.js';

export class ClarityConnector implements AnalyticsConnector {
  readonly id = 'clarity';
  private readonly env: NodeJS.ProcessEnv;
  private readonly http: ConnectorHttpOptions;

  constructor(env: NodeJS.ProcessEnv = process.env, http: ConnectorHttpOptions = {}) {
    this.env = env;
    this.http = http;
  }

  status(): ConnectorHealth {
    const required = ['WIS_CLARITY_PROJECT_ID', 'WIS_CLARITY_API_TOKEN'];
    const missing = required.filter((k) => !this.env[k]?.trim());
    return {
      id: this.id,
      kind: 'analytics',
      mode: missing.length === 0 ? 'live' : 'unconfigured',
      requiredEnvVars: required,
      missingEnvVars: missing,
      message:
        missing.length === 0
          ? 'Microsoft Clarity Data Export API configured via environment variables.'
          : `Missing ${missing.join(', ')}; Clarity connector is inactive until set.`,
    };
  }

  async fetchSummary(options: { siteUrl: string; days?: number }): Promise<AnalyticsSummary> {
    // The Data Export API only serves the last 1 to 3 days
    const requested = Number.isFinite(options.days) ? Math.trunc(options.days as number) : 3;
    const days = Math.min(3, Math.max(1, requested));
    const health = this.status();
    if (health.mode !== 'live') {
      return {
        provider: this.id,
        windowDays: days,
        totalSessions: 0,
        topPages: [],
      };
    }

    const token = this.env.WIS_CLARITY_API_TOKEN!.trim();
    const response = await connectorFetch(
      'Microsoft Clarity API',
      `https://www.clarity.ms/export-data/api/v1/project-live-insights?numOfDays=${days}&dimension1=URL`,
      {
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
      },
      this.http
    );

    if (!response.ok) {
      throw new Error(`Microsoft Clarity API returned HTTP ${response.status}`);
    }

    const payload = (await response.json()) as unknown;
    const topPages = parseClarityTraffic(payload);
    return {
      provider: this.id,
      windowDays: days,
      totalSessions: topPages.reduce((sum, p) => sum + p.sessions, 0),
      topPages: topPages.slice(0, 25),
    };
  }
}

/**
 * Reads the `Traffic` metric from a Clarity live-insights export. Each row in
 * `information` carries a `totalSessionCount` (string or number) for one URL.
 */
export function parseClarityTraffic(payload: unknown): AnalyticsPageMetric[] {
  if (!Array.isArray(payload)) return [];
  const byPath = new Map<string, number>();

  for (const metric of payload) {
    if (!metric || typeof metric !== 'object') continue;
    const record = metric as Record<string, unknown>;
    if (String(record.metricName ?? '').toLowerCase() !== 'traffic') continue;
    if (!Array.isArray(record.information)) continue;

    for (const row of record.information) {
      if (!row || typeof row !== 'object') continue;
      const info = row as Record<string, unknown>;
      const sessions = Number(info.totalSessionCount ?? 0);
      if (!Number.isFinite(sessions) || sessions <= 0) continue;
      const rawUrl = info.URL ?? info.Url ?? info.url;
      const pagePath = typeof rawUrl === 'string' && rawUrl.trim() ? rawUrl.trim() : '(all pages)';
      byPath.set(pagePath, (byPath.get(pagePath) ?? 0) + sessions);
    }
  }

  return Array.from(byPath, ([pagePath, sessions]) => ({ path: pagePath, sessions })).sort(
    (a, b) => b.sessions - a.sessions || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  );
}
