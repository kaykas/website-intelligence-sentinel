export interface ConnectorHealth {
  id: string;
  kind: 'searchConsole' | 'analytics' | 'indexing' | 'crawler' | 'llm';
  mode: 'live' | 'mock' | 'unconfigured';
  requiredEnvVars: string[];
  missingEnvVars: string[];
  message: string;
}

export interface SearchQueryRow {
  query: string;
  page?: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface SearchConsoleConnector {
  readonly id: string;
  status(): ConnectorHealth;
  fetchQueries(options: {
    siteUrl: string;
    days?: number;
    rowLimit?: number;
    csvPath?: string;
  }): Promise<SearchQueryRow[]>;
}

export interface AnalyticsPageMetric {
  path: string;
  sessions: number;
  bounceRate?: number;
  avgEngagementSeconds?: number;
}

export interface AnalyticsSummary {
  provider: string;
  windowDays: number;
  totalSessions: number;
  topPages: AnalyticsPageMetric[];
}

export interface AnalyticsConnector {
  readonly id: string;
  status(): ConnectorHealth;
  fetchSummary(options: { siteUrl: string; days?: number }): Promise<AnalyticsSummary>;
}

export interface IndexingSubmissionResult {
  provider: string;
  submittedUrls: string[];
  accepted: boolean;
  httpStatus?: number;
  message: string;
}

export interface IndexingConnector {
  readonly id: string;
  status(): ConnectorHealth;
  submitUrls(options: { siteUrl: string; urls: string[] }): Promise<IndexingSubmissionResult>;
}

export interface CrawledPage {
  url: string;
  status: number;
  title?: string;
  markdown: string;
}

export interface CrawlerConnector {
  readonly id: string;
  status(): ConnectorHealth;
  scrapeUrl(url: string): Promise<CrawledPage>;
}

export interface LlmCompletionRequest {
  system?: string;
  prompt: string;
  maxTokens?: number;
}

export interface LlmCompletionResponse {
  provider: string;
  model: string;
  text: string;
  usage?: { inputTokens?: number; outputTokens?: number };
}

export interface LlmConnector {
  readonly id: string;
  status(): ConnectorHealth;
  complete(request: LlmCompletionRequest): Promise<LlmCompletionResponse>;
}

export interface ConnectorBundle {
  searchConsole: SearchConsoleConnector;
  analytics: AnalyticsConnector;
  indexing: IndexingConnector;
  crawler: CrawlerConnector;
  llm: LlmConnector;
  statuses(): ConnectorHealth[];
}
