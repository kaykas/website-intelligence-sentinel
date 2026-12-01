import type { AnalyticsConnector, AnalyticsSummary, ConnectorHealth } from './types.js';

export class ClarityConnector implements AnalyticsConnector {
  readonly id = 'clarity';
  private readonly env: NodeJS.ProcessEnv;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.env = env;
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
    const days = Math.min(options.days ?? 3, 3);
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
    const response = await fetch(
      `https://www.clarity.ms/export-data/api/v1/project-live-insights?numOfDays=${days}&dimension1=URL`,
      {
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
      }
    );

    if (!response.ok) {
      throw new Error(`Microsoft Clarity API returned HTTP ${response.status}`);
    }

    const payload = (await response.json()) as unknown;
    const rows = Array.isArray(payload) ? payload : [];
    return {
      provider: this.id,
      windowDays: days,
      totalSessions: rows.length,
      topPages: [],
    };
  }
}
