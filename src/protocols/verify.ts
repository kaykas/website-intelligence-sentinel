import { lookup as dnsLookup } from 'node:dns/promises';
import {
  appendReceipt,
  createLaneResult,
  getLedgerPath,
  type LaneResultV1,
  type LaneState,
} from '../contracts.js';
import { WIS_VERSION } from '../version.js';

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
  /**
   * DNS resolver used to screen hostnames before each request. Defaults to the
   * system resolver for real network fetches and is skipped when a custom
   * `fetchImpl` is injected without one.
   */
  lookupImpl?: HostLookup;
}

const BLOCKED_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
  'instance-data.ec2.internal',
]);

// Exact IPv4 metadata endpoints that sit outside 169.254.0.0/16
const BLOCKED_IPV4_ADDRESSES = new Set([
  '100.100.100.200', // Alibaba Cloud metadata
  '168.63.129.16', // Azure WireServer
  '192.0.0.192', // Oracle Cloud classic metadata
]);

const BLOCKED_TARGET_MESSAGE =
  'Blocked verification URL: link-local and cloud metadata IP addresses are not allowed.';

function parseIpv4(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const octets = m.slice(1, 5).map(Number);
  return octets.every((o) => o >= 0 && o <= 255) ? octets : null;
}

function isBlockedIpv4(octets: number[]): boolean {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8 "this network" (0.0.0.0 reaches local listeners)
  if (a === 169 && b === 254) return true; // link-local, AWS/GCP/Azure/DO metadata, ECS task metadata
  return BLOCKED_IPV4_ADDRESSES.has(octets.join('.'));
}

/** Expands an IPv6 literal (no brackets) into 8 hextets, or null when malformed. */
function parseIpv6(raw: string): number[] | null {
  let host = raw;
  const zoneIdx = host.indexOf('%');
  if (zoneIdx !== -1) host = host.slice(0, zoneIdx);
  if (!host.includes(':') || !/^[0-9a-f:.]+$/i.test(host)) return null;

  // Convert an embedded dotted-quad tail (::ffff:1.2.3.4) into two hextets
  const lastColon = host.lastIndexOf(':');
  const tail = host.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIpv4(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    host = `${host.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = host.split('::');
  if (halves.length > 2) return null;
  const toGroups = (part: string): number[] | null => {
    if (!part) return [];
    const groups: number[] = [];
    for (const g of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
      groups.push(parseInt(g, 16));
    }
    return groups;
  };
  const head = toGroups(halves[0]);
  const rest = halves.length === 2 ? toGroups(halves[1]) : [];
  if (!head || !rest) return null;

  if (halves.length === 1) {
    return head.length === 8 ? head : null;
  }
  const missing = 8 - head.length - rest.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...rest];
}

function isBlockedIpv6(groups: number[]): boolean {
  const embeddedV4 = (): number[] => [
    groups[6] >> 8,
    groups[6] & 0xff,
    groups[7] >> 8,
    groups[7] & 0xff,
  ];
  const leadingZeros = (count: number): boolean => groups.slice(0, count).every((g) => g === 0);

  if (groups.every((g) => g === 0)) return true; // :: unspecified address
  if ((groups[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if (groups[0] === 0xfd00 && groups[1] === 0x0ec2) return true; // AWS IMDS / ECS over IPv6
  if (groups[0] === 0xfd20 && groups[1] === 0x00ce) return true; // GCP metadata over IPv6
  // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d), and NAT64 (64:ff9b::/96)
  if (leadingZeros(5) && groups[5] === 0xffff) return isBlockedIpv4(embeddedV4());
  if (leadingZeros(6) && (groups[6] !== 0 || groups[7] > 1)) return isBlockedIpv4(embeddedV4());
  if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) {
    return isBlockedIpv4(embeddedV4());
  }
  return false;
}

/** True when an IP literal (v4 or v6, brackets optional) is link-local or a cloud metadata endpoint. */
export function isBlockedIpAddress(address: string): boolean {
  const host = address.trim().replace(/^\[|\]$/g, '').toLowerCase();
  const v4 = parseIpv4(host);
  if (v4) return isBlockedIpv4(v4);
  const v6 = parseIpv6(host);
  if (v6) return isBlockedIpv6(v6);
  return false;
}

function isIpLiteral(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '');
  return parseIpv4(host) !== null || parseIpv6(host) !== null;
}

function isBlockedMetadataHost(hostname: string): boolean {
  // Trailing dots are valid FQDN syntax and resolve identically, so strip them before matching
  const host = hostname
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.+$/, '');
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  // Keep rejecting hostnames that merely embed a link-local prefix (wildcard DNS services)
  if (/^169\.254\./.test(host)) return true;
  return isBlockedIpAddress(host);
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

  if (parsed.username || parsed.password) {
    // Credentials would be persisted into receipts and dashboards, and fetch() rejects them anyway
    throw new Error('Invalid verification URL: embedded credentials (user:pass@host) are not allowed.');
  }

  if (isBlockedMetadataHost(parsed.hostname)) {
    throw new Error(BLOCKED_TARGET_MESSAGE);
  }

  return parsed;
}

export type HostLookup = (hostname: string) => Promise<Array<{ address: string }>>;

const defaultHostLookup: HostLookup = (hostname) => dnsLookup(hostname, { all: true });

/**
 * Resolves a hostname and rejects it when any returned address is link-local
 * or a cloud metadata endpoint. Resolution failures are left for fetch() to
 * report so offline and private-DNS setups keep their normal error path.
 */
export async function assertResolvedHostAllowed(
  hostname: string,
  lookupImpl: HostLookup = defaultHostLookup
): Promise<void> {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (!host || isIpLiteral(host)) return; // literals are already checked synchronously

  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookupImpl(host);
  } catch {
    return;
  }
  if (addresses.some((entry) => isBlockedIpAddress(String(entry?.address ?? '')))) {
    throw new Error(
      'Blocked verification URL: hostname resolves to a link-local or cloud metadata IP address.'
    );
  }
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

function describeFetchFailure(err: unknown, timedOut: boolean, timeoutMs: number): Error {
  if (timedOut) {
    return new Error(`Request timed out after ${timeoutMs} ms.`);
  }
  if (err instanceof Error) {
    const cause = (err as Error & { cause?: { code?: unknown } }).cause;
    const code = cause && typeof cause.code === 'string' ? cause.code : '';
    if (code && !err.message.includes(code)) {
      return new Error(`${err.message} (${code})`);
    }
    return err;
  }
  return new Error(String(err));
}

export async function safeFetchText(
  url: string,
  options: {
    timeoutMs?: number;
    maxBodyBytes?: number;
    maxRedirects?: number;
    userAgent?: string;
    fetchImpl?: typeof fetch;
    lookupImpl?: HostLookup;
  } = {}
): Promise<{ status: number; text: string; elapsedMs: number; finalUrl: string }> {
  const timeoutMs = options.timeoutMs ?? 12_000;
  const maxBodyBytes = options.maxBodyBytes ?? MAX_VERIFY_BODY_BYTES;
  const maxRedirects = options.maxRedirects ?? MAX_VERIFY_REDIRECTS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const userAgent = options.userAgent ?? `wis-oss-verify/${WIS_VERSION}`;
  // Screen DNS answers on real network fetches; injected fetch doubles opt in via lookupImpl
  const lookupImpl = options.lookupImpl ?? (options.fetchImpl ? undefined : defaultHostLookup);

  let current = validateVerifyTargetUrl(url);
  const started = Date.now();
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      if (lookupImpl) {
        await assertResolvedHostAllowed(current.hostname, lookupImpl);
      }
      const currentUrl = current.toString();
      const res = await fetchImpl(currentUrl, {
        signal: controller.signal,
        redirect: 'manual',
        headers: { 'user-agent': userAgent },
      });

      const location = res.headers?.get?.('location');
      if (res.status >= 300 && res.status < 400 && res.status !== 304 && location) {
        await res.body?.cancel?.().catch(() => {});
        if (hop === maxRedirects) {
          throw new Error(`Exceeded maximum redirect limit (${maxRedirects}).`);
        }
        let resolvedNext: string;
        try {
          resolvedNext = new URL(location, currentUrl).toString();
        } catch {
          throw new Error('Invalid verification URL: redirect Location header is not a valid URL.');
        }
        current = validateVerifyTargetUrl(resolvedNext);
        continue;
      }

      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel?.().catch(() => {});
        return {
          status: res.status,
          text: '',
          elapsedMs: Date.now() - started,
          finalUrl: currentUrl,
        };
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
  } catch (err) {
    throw describeFetchFailure(err, timedOut, timeoutMs);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Normalizes a verification base URL to `origin + path` with no trailing
 * slash. Query strings are rejected (they would be spliced into every route
 * and persisted into receipts); fragments never reach a server and are dropped.
 */
export function normalizeVerifyBaseUrl(baseUrl: string): string {
  const parsed = validateVerifyTargetUrl(baseUrl);
  if (parsed.search) {
    throw new Error(
      'Invalid verification URL: remove the query string from the base URL and pass paths through routes.'
    );
  }
  const basePath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${basePath}`;
}

export async function verifyLiveSite(
  baseUrl: string,
  options: VerifySiteOptions = {}
): Promise<VerifySiteReport> {
  const normalizedBase = normalizeVerifyBaseUrl(baseUrl);
  const routes = options.routes && options.routes.length > 0 ? options.routes : ['/'];
  const timeoutMs = options.timeoutMs ?? 12_000;
  const maxBodyBytes = options.maxBodyBytes ?? MAX_VERIFY_BODY_BYTES;
  const fetchOptions = {
    timeoutMs,
    maxBodyBytes,
    fetchImpl: options.fetchImpl,
    lookupImpl: options.lookupImpl,
  };

  const checks: RouteCheckResult[] = [];
  let hadNetworkFailure = false;

  // 1. Check page routes
  for (const route of routes) {
    const normalizedRoute = route.startsWith('/') ? route : `/${route}`;
    const targetUrl = `${normalizedBase}${normalizedRoute}`;
    try {
      const res = await safeFetchText(targetUrl, fetchOptions);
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
    const res = await safeFetchText(robotsUrl, fetchOptions);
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
    const res = await safeFetchText(llmsUrl, fetchOptions);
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
