import fs from 'node:fs';
import type {
  AnalyticsConnector,
  AnalyticsSummary,
  ConnectorHealth,
  CrawledPage,
  CrawlerConnector,
  IndexingConnector,
  IndexingSubmissionResult,
  LlmCompletionRequest,
  LlmCompletionResponse,
  LlmConnector,
  SearchConsoleConnector,
  SearchQueryRow,
} from './types.js';

function parseCsvLine(line: string): string[] {
  const values: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      values.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  values.push(current.trim());
  return values;
}

function parseNumber(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[%,\s]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

export function parseGscCsv(csvContent: string): SearchQueryRow[] {
  const lines = csvContent
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    return [];
  }

  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const queryIdx = headers.findIndex((h) =>
    ['query', 'top queries', 'keyword', 'search query'].includes(h)
  );
  const pageIdx = headers.findIndex((h) => ['page', 'url', 'landing page'].includes(h));
  const clicksIdx = headers.findIndex((h) => h === 'clicks');
  const impIdx = headers.findIndex((h) => h === 'impressions');
  const ctrIdx = headers.findIndex((h) => h === 'ctr');
  const posIdx = headers.findIndex((h) => h === 'position' || h === 'avg position');

  if (queryIdx === -1) {
    throw new Error(
      `GSC CSV is missing a query column (found headers: ${headers.join(', ')}).`
    );
  }

  const rows: SearchQueryRow[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = parseCsvLine(lines[i]);
    const query = cols[queryIdx]?.trim();
    if (!query) continue;

    const clicks = clicksIdx >= 0 ? parseNumber(cols[clicksIdx]) : 0;
    const impressions = impIdx >= 0 ? parseNumber(cols[impIdx]) : 0;
    const rawCtr = ctrIdx >= 0 ? cols[ctrIdx] : undefined;
    let ctr = rawCtr ? parseNumber(rawCtr) : impressions > 0 ? clicks / impressions : 0;
    if (rawCtr?.includes('%') || ctr > 1) {
      ctr = ctr / 100;
    }
    const position = posIdx >= 0 ? parseNumber(cols[posIdx]) : 0;
    const page = pageIdx >= 0 && cols[pageIdx] ? cols[pageIdx] : undefined;

    rows.push({
      query,
      page,
      clicks,
      impressions,
      ctr: Number(ctr.toFixed(4)),
      position: Number(position.toFixed(2)),
    });
  }

  return rows;
}

export class LocalSearchConsoleConnector implements SearchConsoleConnector {
  readonly id = 'mock';

  status(): ConnectorHealth {
    return {
      id: this.id,
      kind: 'searchConsole',
      mode: 'mock',
      requiredEnvVars: [],
      missingEnvVars: [],
      message: 'Local zero-key mode active (reads GSC CSV exports when provided).',
    };
  }

  async fetchQueries(options: {
    siteUrl: string;
    days?: number;
    rowLimit?: number;
    csvPath?: string;
  }): Promise<SearchQueryRow[]> {
    if (options.csvPath) {
      const content = fs.readFileSync(options.csvPath, 'utf8');
      const parsed = parseGscCsv(content);
      return options.rowLimit ? parsed.slice(0, options.rowLimit) : parsed;
    }
    return [];
  }
}

export class LocalAnalyticsConnector implements AnalyticsConnector {
  readonly id = 'mock';

  status(): ConnectorHealth {
    return {
      id: this.id,
      kind: 'analytics',
      mode: 'mock',
      requiredEnvVars: [],
      missingEnvVars: [],
      message: 'Local zero-key analytics fallback active.',
    };
  }

  async fetchSummary(options: { siteUrl: string; days?: number }): Promise<AnalyticsSummary> {
    return {
      provider: this.id,
      windowDays: options.days ?? 28,
      totalSessions: 0,
      topPages: [],
    };
  }
}

export class LocalIndexingConnector implements IndexingConnector {
  readonly id = 'mock';

  status(): ConnectorHealth {
    return {
      id: this.id,
      kind: 'indexing',
      mode: 'mock',
      requiredEnvVars: [],
      missingEnvVars: [],
      message: 'Local zero-key indexing dry-run active (no external pings sent).',
    };
  }

  async submitUrls(options: { siteUrl: string; urls: string[] }): Promise<IndexingSubmissionResult> {
    return {
      provider: this.id,
      submittedUrls: options.urls,
      accepted: true,
      httpStatus: 200,
      message: `Dry-run accepted ${options.urls.length} URL(s) locally for ${options.siteUrl}.`,
    };
  }
}

export class LocalCrawlerConnector implements CrawlerConnector {
  readonly id = 'mock';

  status(): ConnectorHealth {
    return {
      id: this.id,
      kind: 'crawler',
      mode: 'mock',
      requiredEnvVars: [],
      missingEnvVars: [],
      message: 'Local HTTP fetch crawler fallback active.',
    };
  }

  async scrapeUrl(url: string): Promise<CrawledPage> {
    const response = await fetch(url, {
      headers: { 'user-agent': 'wis-oss/0.1 (+https://example.com)' },
    });
    const html = await response.text();
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const stripped = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    return {
      url,
      status: response.status,
      title: titleMatch ? titleMatch[1].trim() : undefined,
      markdown: stripped,
    };
  }
}

export class LocalLlmConnector implements LlmConnector {
  readonly id = 'mock';

  status(): ConnectorHealth {
    return {
      id: this.id,
      kind: 'llm',
      mode: 'mock',
      requiredEnvVars: [],
      missingEnvVars: [],
      message: 'Local deterministic fallback active (no external LLM API calls).',
    };
  }

  async complete(request: LlmCompletionRequest): Promise<LlmCompletionResponse> {
    const condensed = request.prompt.replace(/\s+/g, ' ').trim().slice(0, 240);
    return {
      provider: this.id,
      model: 'local-deterministic-v1',
      text: `[local-mock] Deterministic summary for prompt: ${condensed}`,
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  }
}
