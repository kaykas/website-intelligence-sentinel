import {
  appendReceipt,
  createLaneResult,
  getLedgerPath,
  type LaneResultV1,
  type LaneState,
} from '../contracts.js';

export interface RouteCheckResult {
  url: string;
  kind: 'page' | 'robots' | 'llms';
  ok: boolean;
  httpStatus: number | null;
  elapsedMs: number;
  title?: string | null;
  hasMetaDescription?: boolean;
  hasCanonical?: boolean;
  errorMarkersFound: string[];
  failureReason?: string;
}

export interface VerifySiteReport {
  siteUrl: string;
  verifiedAt: string;
  passed: boolean;
  state: LaneState;
  checks: RouteCheckResult[];
  receipt: LaneResultV1;
}

const ERROR_PAGE_MARKERS = [
  'application error: a client-side exception',
  '500 internal server error',
  '404 not found',
  'this page could not be found',
  '__next_error__',
  'unhandled runtime error',
];

export interface VerifySiteOptions {
  routes?: string[];
  timeoutMs?: number;
  recordReceipt?: boolean;
  rootDir?: string;
  stateDir?: string;
  fetchImpl?: typeof fetch;
}

async function timedFetch(
  url: string,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<{ status: number; text: string; elapsedMs: number }> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'user-agent': 'wis-oss-verify/0.1' },
    });
    const text = await res.text();
    return { status: res.status, text, elapsedMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyLiveSite(
  baseUrl: string,
  options: VerifySiteOptions = {}
): Promise<VerifySiteReport> {
  const normalizedBase = baseUrl.trim().replace(/\/+$/, '');
  const routes = options.routes && options.routes.length > 0 ? options.routes : ['/'];
  const timeoutMs = options.timeoutMs ?? 12_000;
  const fetchImpl = options.fetchImpl ?? fetch;

  const checks: RouteCheckResult[] = [];
  let hadNetworkFailure = false;

  // 1. Check page routes
  for (const route of routes) {
    const normalizedRoute = route.startsWith('/') ? route : `/${route}`;
    const targetUrl = `${normalizedBase}${normalizedRoute}`;
    try {
      const res = await timedFetch(targetUrl, timeoutMs, fetchImpl);
      const titleMatch = res.text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : null;
      const hasMetaDescription =
        /<meta\b[^>]*\bname\s*=\s*["']description["'][^>]*\bcontent\s*=\s*["'][^"']+["'][^>]*>/i.test(
          res.text
        ) ||
        /<meta\b[^>]*\bcontent\s*=\s*["'][^"']+["'][^>]*\bname\s*=\s*["']description["'][^>]*>/i.test(
          res.text
        );
      const hasCanonical =
        /<link\b[^>]*\brel\s*=\s*["']canonical["'][^>]*\bhref\s*=\s*["'][^"']+["'][^>]*>/i.test(
          res.text
        ) ||
        /<link\b[^>]*\bhref\s*=\s*["'][^"']+["'][^>]*\brel\s*=\s*["']canonical["'][^>]*>/i.test(
          res.text
        );

      const lower = res.text.toLowerCase();
      const errorMarkersFound = ERROR_PAGE_MARKERS.filter((marker) => lower.includes(marker));

      const failures: string[] = [];
      if (res.status !== 200) failures.push(`HTTP ${res.status}`);
      if (!title) failures.push('missing <title>');
      if (!hasMetaDescription) failures.push('missing meta description');
      if (!hasCanonical) failures.push('missing canonical link');
      if (errorMarkersFound.length > 0) {
        failures.push(`error markers: ${errorMarkersFound.join(', ')}`);
      }

      checks.push({
        url: targetUrl,
        kind: 'page',
        ok: failures.length === 0,
        httpStatus: res.status,
        elapsedMs: res.elapsedMs,
        title,
        hasMetaDescription,
        hasCanonical,
        errorMarkersFound,
        failureReason: failures.length > 0 ? failures.join('; ') : undefined,
      });
    } catch (err) {
      hadNetworkFailure = true;
      checks.push({
        url: targetUrl,
        kind: 'page',
        ok: false,
        httpStatus: null,
        elapsedMs: 0,
        errorMarkersFound: [],
        failureReason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 2. Check /robots.txt
  const robotsUrl = `${normalizedBase}/robots.txt`;
  try {
    const res = await timedFetch(robotsUrl, timeoutMs, fetchImpl);
    const ok = res.status === 200 && res.text.trim().length > 0;
    checks.push({
      url: robotsUrl,
      kind: 'robots',
      ok,
      httpStatus: res.status,
      elapsedMs: res.elapsedMs,
      errorMarkersFound: [],
      failureReason: ok ? undefined : `robots.txt check failed (HTTP ${res.status})`,
    });
  } catch (err) {
    hadNetworkFailure = true;
    checks.push({
      url: robotsUrl,
      kind: 'robots',
      ok: false,
      httpStatus: null,
      elapsedMs: 0,
      errorMarkersFound: [],
      failureReason: err instanceof Error ? err.message : String(err),
    });
  }

  // 3. Check /llms.txt
  const llmsUrl = `${normalizedBase}/llms.txt`;
  try {
    const res = await timedFetch(llmsUrl, timeoutMs, fetchImpl);
    const hasHeading = /^#\s+\S/m.test(res.text);
    const ok = res.status === 200 && hasHeading;
    checks.push({
      url: llmsUrl,
      kind: 'llms',
      ok,
      httpStatus: res.status,
      elapsedMs: res.elapsedMs,
      errorMarkersFound: [],
      failureReason: ok
        ? undefined
        : res.status !== 200
          ? `llms.txt returned HTTP ${res.status}`
          : 'llms.txt missing Markdown H1 header',
    });
  } catch (err) {
    hadNetworkFailure = true;
    checks.push({
      url: llmsUrl,
      kind: 'llms',
      ok: false,
      httpStatus: null,
      elapsedMs: 0,
      errorMarkersFound: [],
      failureReason: err instanceof Error ? err.message : String(err),
    });
  }

  const passedCount = checks.filter((c) => c.ok).length;
  const passed = passedCount === checks.length;
  const state: LaneState = passed
    ? 'CLOSED_VERIFIED'
    : hadNetworkFailure && passedCount === 0
      ? 'BLOCKED'
      : 'FIXED_UNVERIFIED';

  const failingSummary = checks
    .filter((c) => !c.ok)
    .map((c) => `${c.url}: ${c.failureReason}`)
    .join(' | ');

  const receipt = createLaneResult({
    laneId: 'verify',
    siteUrl: normalizedBase,
    state,
    summary: passed
      ? `All ${checks.length} live checks passed on ${normalizedBase}.`
      : `${passedCount}/${checks.length} checks passed on ${normalizedBase}.`,
    score: Math.round((passedCount / Math.max(1, checks.length)) * 100),
    findingsCount: checks.length - passedCount,
    evidence: {
      checkedUrls: checks.map((c) => ({
        url: c.url,
        kind: c.kind,
        httpStatus: c.httpStatus,
        ok: c.ok,
        elapsedMs: c.elapsedMs,
      })),
    },
    failureReason: passed ? undefined : failingSummary,
  });

  if (options.recordReceipt && options.rootDir) {
    appendReceipt(getLedgerPath(options.rootDir, options.stateDir), receipt);
  }

  return {
    siteUrl: normalizedBase,
    verifiedAt: receipt.createdAt,
    passed,
    state,
    checks,
    receipt,
  };
}
