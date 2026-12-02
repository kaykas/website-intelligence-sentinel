import fs from 'node:fs';
import { safeFetchText } from '../protocols/verify.js';
import { WIS_VERSION } from '../version.js';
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

function parseCsvLine(line: string, delimiter: ',' | ';' = ','): string[] {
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
    } else if (ch === delimiter && !inQuotes) {
      values.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  values.push(current.trim());
  return values;
}

const QUERY_HEADER_NAMES = new Set(['query', 'top queries', 'keyword', 'search query']);

function detectCsvDelimiter(headerLine: string): ',' | ';' {
  const commaCols = parseCsvLine(headerLine, ',').map((h) => h.toLowerCase());
  const semiCols = parseCsvLine(headerLine, ';').map((h) => h.toLowerCase());
  const commaHasQuery = commaCols.some((h) => QUERY_HEADER_NAMES.has(h));
  const semiHasQuery = semiCols.some((h) => QUERY_HEADER_NAMES.has(h));

  if (!commaHasQuery && semiHasQuery) {
    return ';';
  }
  if (commaCols.length <= 1 && semiCols.length > 1) {
    return ';';
  }
  return ',';
}

function parseStrictNumber(raw: string | undefined, delimiter: ',' | ';'): number {
  if (!raw || !raw.trim()) return 0;
  let cleaned = raw.replace(/[%\s]/g, '');
  if (delimiter === ';' && /^-?\d+,\d+$/.test(cleaned)) {
    cleaned = cleaned.replace(',', '.');
  } else {
    cleaned = cleaned.replace(/,/g, '');
  }
  const n = Number(cleaned);
  if (!Number.isFinite(n)) {
    throw new Error('Invalid GSC CSV: non-finite numeric value in metrics column.');
  }
  return n;
}

export function parseGscCsv(csvContent: string): SearchQueryRow[] {
  const normalizedContent = csvContent.replace(/^\uFEFF/, '');
  const lines = normalizedContent
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    return [];
  }

  const delimiter = detectCsvDelimiter(lines[0]);
  const headers = parseCsvLine(lines[0], delimiter).map((h) => h.toLowerCase());
  const queryIdx = headers.findIndex((h) => QUERY_HEADER_NAMES.has(h));
  const pageIdx = headers.findIndex((h) => ['page', 'url', 'landing page'].includes(h));
  const clicksIdx = headers.findIndex((h) => h === 'clicks');
  const impIdx = headers.findIndex((h) => h === 'impressions');
  const ctrIdx = headers.findIndex((h) => h === 'ctr');
  const posIdx = headers.findIndex((h) => h === 'position' || h === 'avg position');

  if (queryIdx === -1) {
    throw new Error("Invalid GSC CSV: required 'query' column header not found.");
  }

  const rows: SearchQueryRow[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = parseCsvLine(lines[i], delimiter);
    const query = cols[queryIdx]?.trim();
    if (!query) continue;

    const clicks = clicksIdx >= 0 ? parseStrictNumber(cols[clicksIdx], delimiter) : 0;
    const impressions = impIdx >= 0 ? parseStrictNumber(cols[impIdx], delimiter) : 0;
    const rawCtr = ctrIdx >= 0 ? cols[ctrIdx] : undefined;
    let ctr: number;
    if (rawCtr && rawCtr.trim()) {
      ctr = parseStrictNumber(rawCtr, delimiter);
      if (rawCtr.includes('%') || ctr > 1) {
        ctr = ctr / 100;
      }
    } else {
      ctr = impressions > 0 ? clicks / impressions : 0;
    }
    if (!Number.isFinite(ctr)) {
      throw new Error('Invalid GSC CSV: non-finite numeric value in metrics column.');
    }
    ctr = Math.min(1, Math.max(0, ctr));

    const position = posIdx >= 0 ? parseStrictNumber(cols[posIdx], delimiter) : 0;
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
    const res = await safeFetchText(url, {
      userAgent: `wis-oss/${WIS_VERSION} (+https://github.com/kaykas/website-intelligence-sentinel)`,
    });
    const html = res.text;
    const titleMatch = html.match(/<title[^>]{0,200}>([\s\S]{1,300}?)<\/title>/i);

    const stripBlock = (input: string, tag: string): string => {
      const lower = input.toLowerCase();
      const open = `<${tag}`;
      const close = `</${tag}>`;
      let out = '';
      let pos = 0;
      while (pos < input.length) {
        const start = lower.indexOf(open, pos);
        if (start === -1) {
          out += input.slice(pos);
          break;
        }
        const openEnd = lower.indexOf('>', start + open.length);
        if (openEnd === -1) {
          out += input.slice(pos);
          break;
        }
        const closeIdx = lower.indexOf(close, openEnd + 1);
        if (closeIdx === -1) {
          out += input.slice(pos);
          break;
        }
        out += `${input.slice(pos, start)} `;
        pos = closeIdx + close.length;
      }
      return out;
    };

    const withoutBlocks = stripBlock(stripBlock(html, 'script'), 'style');
    const stripped = withoutBlocks
      .replace(/<[^>]{1,500}>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    return {
      url: res.finalUrl,
      status: res.status,
      title: titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : undefined,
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
