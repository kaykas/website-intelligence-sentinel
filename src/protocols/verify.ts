import {
  appendReceipt,
  createLaneResult,
  getLedgerPath,
  type LaneResultV1,
  type LaneState,
} from '../contracts.js';

export const MAX_VERIFY_BODY_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_VERIFY_REDIRECTS = 5;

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
  maxBodyBytes?: number;
  recordReceipt?: boolean;
  rootDir?: string;
  stateDir?: string;
  fetchImpl?: typeof fetch;
}

function isBlockedMetadataHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    host === '0.0.0.0' ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host === '100.100.100.200'
  ) {
    return true;
  }
  if (/^169\.254\./.test(host)) {
    return true;
  }
  if (/^fe80:/i.test(host)) {
    return true;
  }
  if (/^::ffff:(?:169\.254\.|a9fe:|0\.0\.0\.0|0:0$)/i.test(host)) {
    return true;
  }
  return false;
}

export function validateVerifyTargetUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid verification URL: must be a valid http: or https: URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Invalid verification URL: only http: and https: schemes are allowed.');
  }

  if (isBlockedMetadataHost(parsed.hostname)) {
    throw new Error(
      'Blocked verification URL: link-local and cloud metadata IP addresses are not allowed.'
    );
  }

  return parsed;
}

function parseTagAttributes(tagInner: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe =
    /\b([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]{0,500})"|'([^']{0,500})'|([^\s"'=<>`]{1,500}))/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(tagInner)) !== null) {
    attrs[m[1].toLowerCase()] = (m[2] ?? m[3] ?? m[4] ?? '').trim();
  }
  return attrs;
}

function hasMetaDescriptionTag(html: string): boolean {
  const re = /<meta\b([^>]{1,500})>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const attrs = parseTagAttributes(m[1]);
    if (attrs.name?.toLowerCase() === 'description' && Boolean(attrs.content)) {
      return true;
    }
  }
  return false;
}

function hasCanonicalLinkTag(html: string): boolean {
  const re = /<link\b([^>]{1,500})>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const attrs = parseTagAttributes(m[1]);
    if (attrs.rel?.toLowerCase().split(/\s+/).includes('canonical') && Boolean(attrs.href)) {
      return true;
    }
  }
  return false;
}

export async function readResponseTextCapped(res: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = res.headers?.get?.('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel?.().catch(() => {});
      throw new Error(`Response body exceeded maximum allowed size of ${maxBytes} bytes.`);
    }
  }

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error(`Response body exceeded maximum allowed size of ${maxBytes} bytes.`);
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(merged);
  }

  const text = await res.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new Error(`Response body exceeded maximum allowed size of ${maxBytes} bytes.`);
  }
  return text;
}

export async function safeFetchText(
  url: string,
  options: {
    timeoutMs?: number;
    maxBodyBytes?: number;
    maxRedirects?: number;
    userAgent?: string;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<{ status: number; text: string; elapsedMs: number; finalUrl: string }> {
  const timeoutMs = options.timeoutMs ?? 12_000;
  const maxBodyBytes = options.maxBodyBytes ?? MAX_VERIFY_BODY_BYTES;
  const maxRedirects = options.maxRedirects ?? MAX_VERIFY_REDIRECTS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const userAgent = options.userAgent ?? 'wis-oss-verify/0.2';

  let currentUrl = validateVerifyTargetUrl(url).toString();
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const res = await fetchImpl(currentUrl, {
        signal: controller.signal,
        redirect: 'manual',
        headers: { 'user-agent': userAgent },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers?.get?.('location');
        await res.body?.cancel?.().catch(() => {});
        if (!location) {
          return {
            status: res.status,
            text: '',
            elapsedMs: Date.now() - started,
            finalUrl: currentUrl,
          };
        }
        if (hop === maxRedirects) {
          throw new Error(`Exceeded maximum redirect limit (${maxRedirects}).`);
        }
        const resolvedNext = new URL(location, currentUrl).toString();
        currentUrl = validateVerifyTargetUrl(resolvedNext).toString();
        continue;
      }

      if (res.url) {
        validateVerifyTargetUrl(res.url);
      }
      const text = await readResponseTextCapped(res, maxBodyBytes);
      return {
        status: res.status,
        text,
        elapsedMs: Date.now() - started,
        finalUrl: currentUrl,
      };
    }
    throw new Error(`Exceeded maximum redirect limit (${maxRedirects}).`);
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyLiveSite(
  baseUrl: string,
  options: VerifySiteOptions = {}
): Promise<VerifySiteReport> {
  validateVerifyTargetUrl(baseUrl);
  const normalizedBase = baseUrl.trim().replace(/\/+$/, '');
  const routes = options.routes && options.routes.length > 0 ? options.routes : ['/'];
  const timeoutMs = options.timeoutMs ?? 12_000;
  const maxBodyBytes = options.maxBodyBytes ?? MAX_VERIFY_BODY_BYTES;
  const fetchImpl = options.fetchImpl ?? fetch;

  const checks: RouteCheckResult[] = [];
  let hadNetworkFailure = false;

  // 1. Check page routes
  for (const route of routes) {
    const normalizedRoute = route.startsWith('/') ? route : `/${route}`;
    const targetUrl = `${normalizedBase}${normalizedRoute}`;
    try {
      const res = await safeFetchText(targetUrl, { timeoutMs, maxBodyBytes, fetchImpl });
      const titleMatch = res.text.match(/<title[^>]{0,200}>([\s\S]{1,300}?)<\/title>/i);
      const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : null;
      const hasMetaDescription = hasMetaDescriptionTag(res.text);
      const hasCanonical = hasCanonicalLinkTag(res.text);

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
    const res = await safeFetchText(robotsUrl, { timeoutMs, maxBodyBytes, fetchImpl });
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
    const res = await safeFetchText(llmsUrl, { timeoutMs, maxBodyBytes, fetchImpl });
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
