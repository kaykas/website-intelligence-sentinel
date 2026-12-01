import type {
  ConnectorHealth,
  IndexingConnector,
  IndexingSubmissionResult,
} from './types.js';

export class BingIndexNowConnector implements IndexingConnector {
  readonly id = 'bing-indexnow';
  private readonly env: NodeJS.ProcessEnv;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.env = env;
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

    const parsed = new URL(options.siteUrl);
    const key = this.env.WIS_INDEXNOW_KEY!.trim();
    const keyLocation =
      this.env.WIS_INDEXNOW_KEY_LOCATION?.trim() || `${parsed.origin}/${key}.txt`;

    const response = await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        host: parsed.host,
        key,
        keyLocation,
        urlList: options.urls,
      }),
    });

    return {
      provider: this.id,
      submittedUrls: options.urls,
      accepted: response.ok,
      httpStatus: response.status,
      message: response.ok
        ? `Submitted ${options.urls.length} URL(s) to IndexNow.`
        : `IndexNow returned HTTP ${response.status}.`,
    };
  }
}
