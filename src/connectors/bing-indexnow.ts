import type {
  ConnectorHealth,
  IndexingConnector,
  IndexingSubmissionResult,
} from './types.js';
import { connectorFetch, type ConnectorHttpOptions } from './http.js';

const INDEXNOW_MAX_URLS_PER_REQUEST = 10_000;

export class BingIndexNowConnector implements IndexingConnector {
  readonly id = 'bing-indexnow';
  private readonly env: NodeJS.ProcessEnv;
  private readonly http: ConnectorHttpOptions;

  constructor(env: NodeJS.ProcessEnv = process.env, http: ConnectorHttpOptions = {}) {
    this.env = env;
    this.http = http;
  }

  status(): ConnectorHealth {
    const required = ['WIS_INDEXNOW_KEY'];
    const missing = required.filter((k) => !this.env[k]?.trim());
    return {
      id: this.id,
      kind: 'indexing',
      mode: missing.length === 0 ? 'live' : 'unconfigured',
      requiredEnvVars: required,
      missingEnvVars: missing,
      message:
        missing.length === 0
          ? 'IndexNow submission configured via WIS_INDEXNOW_KEY.'
          : 'Set WIS_INDEXNOW_KEY to enable live Bing/IndexNow URL submission.',
    };
  }

  async submitUrls(options: { siteUrl: string; urls: string[] }): Promise<IndexingSubmissionResult> {
    const health = this.status();
    if (health.mode !== 'live') {
      return {
        provider: this.id,
        submittedUrls: [],
        accepted: false,
        message: health.message,
      };
    }

    let parsed: URL;
    try {
      parsed = new URL(options.siteUrl);
    } catch {
      return {
        provider: this.id,
        submittedUrls: [],
        accepted: false,
        message: 'IndexNow submission skipped: siteUrl is not a valid URL.',
      };
    }

    // IndexNow rejects the whole batch (HTTP 422) when any URL is on another host
    const sameHostUrls = Array.from(
      new Set(
        options.urls.filter((candidate) => {
          try {
            const u = new URL(candidate);
            return (u.protocol === 'http:' || u.protocol === 'https:') && u.host === parsed.host;
          } catch {
            return false;
          }
        })
      )
    ).slice(0, INDEXNOW_MAX_URLS_PER_REQUEST);
    const droppedCount = options.urls.length - sameHostUrls.length;

    if (sameHostUrls.length === 0) {
      return {
        provider: this.id,
        submittedUrls: [],
        accepted: false,
        message: `IndexNow submission skipped: no URLs on ${parsed.host} to submit.`,
      };
    }

    const key = this.env.WIS_INDEXNOW_KEY!.trim();
    const keyLocation =
      this.env.WIS_INDEXNOW_KEY_LOCATION?.trim() || `${parsed.origin}/${key}.txt`;

    const response = await connectorFetch(
      'IndexNow',
      'https://api.indexnow.org/indexnow',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          host: parsed.host,
          key,
          keyLocation,
          urlList: sameHostUrls,
        }),
      },
      this.http
    );

    const droppedNote =
      droppedCount > 0
        ? ` Skipped ${droppedCount} URL(s) that were off-host, duplicated, or over the batch limit.`
        : '';
    return {
      provider: this.id,
      submittedUrls: sameHostUrls,
      accepted: response.ok,
      httpStatus: response.status,
      message: response.ok
        ? `Submitted ${sameHostUrls.length} URL(s) to IndexNow.${droppedNote}`
        : `IndexNow returned HTTP ${response.status}.${droppedNote}`,
    };
  }
}
