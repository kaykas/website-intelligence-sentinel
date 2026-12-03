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
export const MAX_CANONICAL_HOPS = 5;
export const DEFAULT_SOFT_404_PATH = '/__wis-soft-404-probe-nonexistent';
export const DEFAULT_BROWSER_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const DEFAULT_COMPARE_CRAWLERS: ReadonlyArray<{ name: string; userAgent: string }> = [
  { name: 'Googlebot', userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' },
  { name: 'OAI-SearchBot', userAgent: 'OAI-SearchBot/1.0 (+https://openai.com/searchbot)' },
  { name: 'GPTBot', userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)' },
];

export type CheckStatus = 'pass' | 'fail' | 'inconclusive';

export interface UaDiffEntry {
  url: string;
  crawler: string;
  crawlerUserAgent: string;
  crawlerContentType?: string | null;
  browserStatus: number | null;
  crawlerStatus: number | null;
  browserTitle: string | null;
  crawlerTitle: string | null;
  browserCanonical: string | null;
  crawlerCanonical: string | null;
  challengeDetected: boolean;
  inconclusive?: boolean;
  diverged: boolean;
  reasons: string[];
}

export interface RouteCheckResult {
  url: string;
  kind: 'page' | 'robots' | 'llms' | 'soft404' | 'ua-diff';
  ok: boolean;
  status?: CheckStatus;
  blockedByBotCheck?: boolean;
  httpStatus: number | null;
  elapsedMs: number;
  title?: string | null;
  hasMetaDescription?: boolean;
  hasCanonical?: boolean;
  canonicalUrl?: string | null;
  canonicalChain?: string[];
  uaDiff?: UaDiffEntry;
  errorMarkersFound: string[];
  failureReason?: string;
}

export interface VerifySiteReport {
  siteUrl: string;
  verifiedAt: string;
  passed: boolean;
  state: LaneState;
  checks: RouteCheckResult[];
  uaDiffs?: UaDiffEntry[];
  receipt: LaneResultV1;
}

const VISIBLE_ERROR_PAGE_MARKERS = [
  'application error: a client-side exception',
  '500 internal server error',
  '404 not found',
  'this page could not be found',
  'unhandled runtime error',
];

const STRUCTURAL_ERROR_PAGE_MARKERS = ['__next_error__'];

const BOT_CHALLENGE_MARKERS = [
  'just a moment...',
  'attention required! | cloudflare',
  'checking your browser before accessing',
  'verify you are human',
  'enable javascript and cookies to continue',
  'cf-chl-bypass',
  '__cf_chl_',
  'challenge-platform',
  'pardon our interruption',
  'human verification',
  'ddos-guard',
  'access denied',
];

export function detectBotChallenge(body: string, cfMitigated?: string | null): boolean {
  if (cfMitigated && /challenge/i.test(cfMitigated)) {
    return true;
  }
  const lower = body.toLowerCase();
  return BOT_CHALLENGE_MARKERS.some((marker) => lower.includes(marker));
}

function resolveCompareCrawlers(
  spec: boolean | string[] | undefined
): Array<{ name: string; userAgent: string }> {
  if (!spec) return [];
  if (spec === true) return [...DEFAULT_COMPARE_CRAWLERS];
  const byName = new Map(DEFAULT_COMPARE_CRAWLERS.map((c) => [c.name.toLowerCase(), c]));
  const out: Array<{ name: string; userAgent: string }> = [];
  for (const raw of spec) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const preset = byName.get(trimmed.toLowerCase());
    if (preset) {
      out.push(preset);
    } else {
      const cleanUa = sanitizeUserAgent(trimmed)!;
      const shortName = cleanUa.split(/[\s/]/)[0] || cleanUa.slice(0, 24);
      out.push({ name: shortName, userAgent: cleanUa });
    }
  }
  return out;
}

export function isMarkdownContentType(contentType: string | null | undefined): boolean {
  if (!contentType) return false;
  return /^\s*text\/(?:x-)?markdown(?:\s*;|$)/i.test(contentType);
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeHtmlEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower in NAMED_HTML_ENTITIES) {
      return NAMED_HTML_ENTITIES[lower];
    }
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return match;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return match;
    }
    return match;
  });
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    const inner = trimmed.slice(1, -1);
    return trimmed.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\') : inner;
  }
  return trimmed;
}

export function extractMarkdownFrontmatter(text: string): {
  fields: Record<string, string>;
  body: string;
} {
  const m = text.match(/^---[ \t]*\r?\n([\s\S]{0,8192}?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!m) {
    return { fields: {}, body: text };
  }
  const fields: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.+)$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const val = unquoteYamlScalar(kv[2]);
    if (val) fields[key] = val;
  }
  return { fields, body: text.slice(m[0].length) };
}

function extractMarkdownTitle(text: string): string | null {
  const { fields, body } = extractMarkdownFrontmatter(text);
  if (fields.title) {
    const normalized = fields.title.replace(/\s+/g, ' ').trim();
    if (normalized) return normalized;
  }
  const h1 = body.match(/^[ \t]*#[ \t]+(.+?)[ \t]*#*[ \t]*$/m);
  if (h1) {
    const normalized = h1[1].replace(/\s+/g, ' ').trim();
    if (normalized) return normalized;
  }
  return null;
}

export function extractTitle(body: string, contentType?: string | null): string | null {
  if (isMarkdownContentType(contentType)) {
    const mdTitle = extractMarkdownTitle(body);
    if (mdTitle) return mdTitle;
  }
  const m = body.match(/<title[^>]{0,200}>([\s\S]{1,300}?)<\/title>/i);
  if (m) {
    const cleaned = decodeHtmlEntities(m[1]).replace(/\s+/g, ' ').trim();
    return cleaned || null;
  }
  if (!/<(?:!doctype|html)\b/i.test(body.slice(0, 512))) {
    const { fields } = extractMarkdownFrontmatter(body);
    if (fields.title) {
      const normalized = fields.title.replace(/\s+/g, ' ').trim();
      if (normalized) return normalized;
    }
  }
  return null;
}

/**
 * Removes <script>, <style>, and <template> blocks in guaranteed linear time so
 * serialized framework payloads (such as Next.js App Router default notFound
 * RSC strings inside self.__next_f.push scripts) do not cause false positives
 * on healthy HTTP 200 pages.
 */
export function stripNonVisibleHtmlBlocks(html: string): string {
  const lower = html.toLowerCase();
  const tags = ['script', 'style', 'template'];
  let out = '';
  let pos = 0;

  while (pos < html.length) {
    let nextStart = -1;
    let matchedTag = '';
    for (const tag of tags) {
      let searchFrom = pos;
      while (searchFrom < lower.length) {
        const idx = lower.indexOf(`<${tag}`, searchFrom);
        if (idx === -1) break;
        const after = lower[idx + tag.length + 1];
        if (!after || after === '>' || after === '/' || /\s/.test(after)) {
          if (nextStart === -1 || idx < nextStart) {
            nextStart = idx;
            matchedTag = tag;
          }
          break;
        }
        searchFrom = idx + tag.length + 1;
      }
    }

    if (nextStart === -1) {
      out += html.slice(pos);
      break;
    }

    out += html.slice(pos, nextStart);
    const openEnd = lower.indexOf('>', nextStart + matchedTag.length + 1);
    if (openEnd === -1) {
      break;
    }
    const closeToken = `</${matchedTag}`;
    const closeStart = lower.indexOf(closeToken, openEnd + 1);
    if (closeStart === -1) {
      break;
    }
    const closeEnd = lower.indexOf('>', closeStart + closeToken.length);
    pos = closeEnd === -1 ? html.length : closeEnd + 1;
  }

  return out;
}

export function findErrorPageMarkers(html: string): string[] {
  const rawLower = html.toLowerCase();
  const visibleLower = stripNonVisibleHtmlBlocks(html).toLowerCase();
  const found: string[] = [];
  for (const marker of VISIBLE_ERROR_PAGE_MARKERS) {
    if (visibleLower.includes(marker)) found.push(marker);
  }
  for (const marker of STRUCTURAL_ERROR_PAGE_MARKERS) {
    if (rawLower.includes(marker)) found.push(marker);
  }
  return found;
}

export interface VerifySiteOptions {
  routes?: string[];
  timeoutMs?: number;
  maxBodyBytes?: number;
  recordReceipt?: boolean;
  rootDir?: string;
  stateDir?: string;
  /** Optional User-Agent header value (e.g. a crawler UA) sent on every verification request. */
  userAgent?: string;
  /** Trace same-origin canonical targets to catch canonical loops and broken targets (default true). */
  checkCanonicals?: boolean;
  /** Probe a nonexistent path to confirm the server/CDN returns HTTP 404 or 410 instead of 200 (default true). */
  checkSoft404?: boolean;
  /** Custom nonexistent path for the soft-404 probe (default '/__wis-soft-404-probe-nonexistent'). */
  soft404Path?: string;
  /**
   * Compare each route as a standard browser vs. crawler user-agents (catches WAF/CDN bot rules
   * that disagree with robots.txt). Pass `true` for the default set (Googlebot, OAI-SearchBot,
   * GPTBot) or an array of crawler names/User-Agent strings.
   */
  compareUserAgents?: boolean | string[];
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

function extractCanonicalHref(html: string): string | null {
  const re = /<link\b([^>]{1,500})>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const attrs = parseTagAttributes(m[1]);
    if (attrs.rel?.toLowerCase().split(/\s+/).includes('canonical') && Boolean(attrs.href)) {
      return attrs.href.replace(/&amp;/gi, '&');
    }
  }
  return null;
}

function sanitizeUserAgent(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new Error('Invalid user-agent header value: must be 1-256 printable ASCII/UTF-8 characters with no control characters.');
  }
  return trimmed;
}

function normalizeSoft404Path(raw: string | undefined): string {
  const pathStr = (raw ?? DEFAULT_SOFT_404_PATH).trim();
  if (
    !pathStr.startsWith('/') ||
    pathStr.includes('?') ||
    pathStr.includes('#') ||
    pathStr.includes('..') ||
    /[\x00-\x1f\x7f\s]/.test(pathStr)
  ) {
    throw new Error('Invalid soft404Path: must be a clean path starting with "/" with no query string, fragment, whitespace, or "..".');
  }
  return pathStr;
}

function normalizeComparableUrl(u: URL): string {
  const cleanPath = u.pathname.replace(/\/+$/, '') || '/';
  return `${u.origin}${cleanPath}${u.search}`;
}

async function verifyCanonicalTarget(
  pageFinalUrl: string,
  canonicalHref: string,
  fetchOptions: {
    timeoutMs: number;
    maxBodyBytes: number;
    userAgent?: string;
    fetchImpl?: typeof fetch;
    lookupImpl?: HostLookup;
  },
  followChain: boolean
): Promise<{ ok: boolean; canonicalUrl: string | null; chain: string[]; reason?: string }> {
  let resolved: URL;
  try {
    resolved = validateVerifyTargetUrl(new URL(canonicalHref, pageFinalUrl).toString());
  } catch (err) {
    return {
      ok: false,
      canonicalUrl: null,
      chain: [pageFinalUrl],
      reason: `invalid canonical href "${canonicalHref}": ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const startUrl = new URL(pageFinalUrl);
  const startNorm = normalizeComparableUrl(startUrl);
  const firstNorm = normalizeComparableUrl(resolved);
  const canonicalUrl = resolved.toString();

  if (firstNorm === startNorm) {
    return { ok: true, canonicalUrl, chain: [pageFinalUrl] };
  }

  // Never send unsolicited requests to third-party origins (e.g. preview deploys pointing to prod)
  if (!followChain || resolved.origin !== startUrl.origin) {
    return { ok: true, canonicalUrl, chain: [pageFinalUrl, canonicalUrl] };
  }

  const visited = new Set<string>([startNorm]);
  const chain: string[] = [pageFinalUrl];
  let current = resolved;

  for (let hop = 1; hop <= MAX_CANONICAL_HOPS; hop += 1) {
    const nextUrl = current.toString();
    const nextNorm = normalizeComparableUrl(current);
    if (visited.has(nextNorm)) {
      return {
        ok: false,
        canonicalUrl,
        chain: [...chain, nextUrl],
        reason: `canonical loop detected (${[...chain, nextUrl].join(' -> ')})`,
      };
    }
    visited.add(nextNorm);
    chain.push(nextUrl);

    let hopRes: { status: number; text: string; elapsedMs: number; finalUrl: string };
    try {
      hopRes = await safeFetchText(nextUrl, fetchOptions);
    } catch (err) {
      return {
        ok: false,
        canonicalUrl,
        chain,
        reason: `canonical target ${nextUrl} failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (hopRes.status !== 200) {
      return {
        ok: false,
        canonicalUrl,
        chain,
        reason: `canonical target ${nextUrl} returned HTTP ${hopRes.status}`,
      };
    }

    const landedUrl = new URL(hopRes.finalUrl);
    const landedNorm = normalizeComparableUrl(landedUrl);
    if (landedNorm !== nextNorm) {
      if (visited.has(landedNorm)) {
        return {
          ok: false,
          canonicalUrl,
          chain: [...chain, hopRes.finalUrl],
          reason: `canonical loop via redirect (${[...chain, hopRes.finalUrl].join(' -> ')})`,
        };
      }
      visited.add(landedNorm);
      chain.push(hopRes.finalUrl);
    }

    const hopCanonicalHref = extractCanonicalHref(hopRes.text);
    if (!hopCanonicalHref) {
      return { ok: true, canonicalUrl, chain };
    }

    let hopNext: URL;
    try {
      hopNext = validateVerifyTargetUrl(new URL(hopCanonicalHref, hopRes.finalUrl).toString());
    } catch (err) {
      return {
        ok: false,
        canonicalUrl,
        chain,
        reason: `canonical target ${nextUrl} has invalid canonical href "${hopCanonicalHref}": ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const hopNextNorm = normalizeComparableUrl(hopNext);
    if (hopNextNorm === landedNorm || hopNextNorm === nextNorm) {
      return { ok: true, canonicalUrl, chain };
    }

    if (visited.has(hopNextNorm)) {
      return {
        ok: false,
        canonicalUrl,
        chain: [...chain, hopNext.toString()],
        reason: `canonical loop detected (${[...chain, hopNext.toString()].join(' -> ')})`,
      };
    }

    if (hopNext.origin !== startUrl.origin) {
      return { ok: true, canonicalUrl, chain: [...chain, hopNext.toString()] };
    }

    current = hopNext;
  }

  return {
    ok: false,
    canonicalUrl,
    chain,
    reason: `canonical chain exceeded ${MAX_CANONICAL_HOPS} hops (${chain.join(' -> ')})`,
  };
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

export interface SafeFetchResult {
  status: number;
  text: string;
  elapsedMs: number;
  finalUrl: string;
  contentType: string | null;
  cfMitigated: string | null;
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
): Promise<SafeFetchResult> {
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

      const contentType = res.headers?.get?.('content-type') ?? null;
      const cfMitigated = res.headers?.get?.('cf-mitigated') ?? null;

      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel?.().catch(() => {});
        return {
          status: res.status,
          text: '',
          elapsedMs: Date.now() - started,
          finalUrl: currentUrl,
          contentType,
          cfMitigated,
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
        contentType,
        cfMitigated,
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
  const originBase = new URL(normalizedBase).origin;
  const routes = options.routes && options.routes.length > 0 ? options.routes : ['/'];
  const timeoutMs = options.timeoutMs ?? 12_000;
  const maxBodyBytes = options.maxBodyBytes ?? MAX_VERIFY_BODY_BYTES;
  const userAgent = sanitizeUserAgent(options.userAgent);
  const checkCanonicals = options.checkCanonicals !== false;
  const checkSoft404 = options.checkSoft404 !== false;
  const soft404Path = checkSoft404 ? normalizeSoft404Path(options.soft404Path) : undefined;
  const fetchOptions = {
    timeoutMs,
    maxBodyBytes,
    userAgent,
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
      if (detectBotChallenge(res.text, res.cfMitigated)) {
        checks.push({
          url: targetUrl,
          kind: 'page',
          ok: false,
          status: 'inconclusive',
          blockedByBotCheck: true,
          httpStatus: res.status,
          elapsedMs: res.elapsedMs,
          errorMarkersFound: [],
          failureReason: `Could not check: bot challenge blocked automated request (HTTP ${res.status})`,
        });
        continue;
      }

      const isMarkdown = isMarkdownContentType(res.contentType);
      const title = extractTitle(res.text, res.contentType);
      const frontmatter = isMarkdown ? extractMarkdownFrontmatter(res.text).fields : {};
      const hasMetaDescription = isMarkdown
        ? Boolean(frontmatter.description)
        : hasMetaDescriptionTag(res.text);
      const canonicalHref = isMarkdown
        ? frontmatter.canonical ?? frontmatter.url ?? null
        : extractCanonicalHref(res.text);
      const hasCanonical = Boolean(canonicalHref);
      const errorMarkersFound = isMarkdown ? [] : findErrorPageMarkers(res.text);

      const failures: string[] = [];
      if (res.status !== 200) failures.push(`HTTP ${res.status}`);
      if (!title) failures.push(isMarkdown ? 'missing title' : 'missing <title>');
      if (!isMarkdown && !hasMetaDescription) failures.push('missing meta description');
      if (!isMarkdown && !hasCanonical) failures.push('missing canonical link');
      if (errorMarkersFound.length > 0) {
        failures.push(`error markers: ${errorMarkersFound.join(', ')}`);
      }

      let canonicalUrl: string | null = null;
      let canonicalChain: string[] | undefined;
      if (canonicalHref && res.status === 200) {
        const canonicalCheck = await verifyCanonicalTarget(
          res.finalUrl,
          canonicalHref,
          fetchOptions,
          checkCanonicals
        );
        canonicalUrl = canonicalCheck.canonicalUrl;
        canonicalChain = canonicalCheck.chain;
        if (!canonicalCheck.ok && canonicalCheck.reason) {
          failures.push(canonicalCheck.reason);
        }
      }

      const ok = failures.length === 0;
      checks.push({
        url: targetUrl,
        kind: 'page',
        ok,
        status: ok ? 'pass' : 'fail',
        httpStatus: res.status,
        elapsedMs: res.elapsedMs,
        title,
        hasMetaDescription,
        hasCanonical,
        canonicalUrl,
        canonicalChain,
        errorMarkersFound,
        failureReason: failures.length > 0 ? failures.join('; ') : undefined,
      });
    } catch (err) {
      hadNetworkFailure = true;
      checks.push({
        url: targetUrl,
        kind: 'page',
        ok: false,
        status: 'fail',
        httpStatus: null,
        elapsedMs: 0,
        errorMarkersFound: [],
        failureReason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 2. Check /robots.txt at origin root (RFC 9309)
  const robotsUrl = `${originBase}/robots.txt`;
  try {
    const res = await safeFetchText(robotsUrl, fetchOptions);
    if (res.status !== 200 && detectBotChallenge(res.text, res.cfMitigated)) {
      checks.push({
        url: robotsUrl,
        kind: 'robots',
        ok: false,
        status: 'inconclusive',
        blockedByBotCheck: true,
        httpStatus: res.status,
        elapsedMs: res.elapsedMs,
        errorMarkersFound: [],
        failureReason: `Could not check: bot challenge blocked robots.txt request (HTTP ${res.status})`,
      });
    } else {
      const ok = res.status === 200 && res.text.trim().length > 0;
      checks.push({
        url: robotsUrl,
        kind: 'robots',
        ok,
        status: ok ? 'pass' : 'fail',
        httpStatus: res.status,
        elapsedMs: res.elapsedMs,
        errorMarkersFound: [],
        failureReason: ok ? undefined : `robots.txt check failed (HTTP ${res.status})`,
      });
    }
  } catch (err) {
    hadNetworkFailure = true;
    checks.push({
      url: robotsUrl,
      kind: 'robots',
      ok: false,
      status: 'fail',
      httpStatus: null,
      elapsedMs: 0,
      errorMarkersFound: [],
      failureReason: err instanceof Error ? err.message : String(err),
    });
  }

  // 3. Check /llms.txt at origin root
  const llmsUrl = `${originBase}/llms.txt`;
  try {
    const res = await safeFetchText(llmsUrl, fetchOptions);
    if (res.status !== 200 && detectBotChallenge(res.text, res.cfMitigated)) {
      checks.push({
        url: llmsUrl,
        kind: 'llms',
        ok: false,
        status: 'inconclusive',
        blockedByBotCheck: true,
        httpStatus: res.status,
        elapsedMs: res.elapsedMs,
        errorMarkersFound: [],
        failureReason: `Could not check: bot challenge blocked llms.txt request (HTTP ${res.status})`,
      });
    } else {
      const hasHeading = /^#\s+\S/m.test(res.text);
      const ok = res.status === 200 && hasHeading;
      checks.push({
        url: llmsUrl,
        kind: 'llms',
        ok,
        status: ok ? 'pass' : 'fail',
        httpStatus: res.status,
        elapsedMs: res.elapsedMs,
        errorMarkersFound: [],
        failureReason: ok
          ? undefined
          : res.status !== 200
            ? `llms.txt returned HTTP ${res.status}`
            : 'llms.txt missing Markdown H1 header',
      });
    }
  } catch (err) {
    hadNetworkFailure = true;
    checks.push({
      url: llmsUrl,
      kind: 'llms',
      ok: false,
      status: 'fail',
      httpStatus: null,
      elapsedMs: 0,
      errorMarkersFound: [],
      failureReason: err instanceof Error ? err.message : String(err),
    });
  }

  // 4. Probe a nonexistent path to catch soft-404s answering HTTP 200
  if (checkSoft404 && soft404Path) {
    const soft404Url = `${normalizedBase}${soft404Path}`;
    try {
      const res = await safeFetchText(soft404Url, fetchOptions);
      const ok = res.status === 404 || res.status === 410;
      if (!ok && detectBotChallenge(res.text, res.cfMitigated)) {
        checks.push({
          url: soft404Url,
          kind: 'soft404',
          ok: false,
          status: 'inconclusive',
          blockedByBotCheck: true,
          httpStatus: res.status,
          elapsedMs: res.elapsedMs,
          errorMarkersFound: [],
          failureReason: `Could not check: bot challenge blocked soft-404 probe (HTTP ${res.status})`,
        });
      } else {
        checks.push({
          url: soft404Url,
          kind: 'soft404',
          ok,
          status: ok ? 'pass' : 'fail',
          httpStatus: res.status,
          elapsedMs: res.elapsedMs,
          errorMarkersFound: [],
          failureReason: ok
            ? undefined
            : res.status === 200
              ? 'soft 404: nonexistent URL returned HTTP 200 instead of 404/410'
              : `expected HTTP 404 or 410 for nonexistent URL, got HTTP ${res.status}`,
        });
      }
    } catch (err) {
      hadNetworkFailure = true;
      checks.push({
        url: soft404Url,
        kind: 'soft404',
        ok: false,
        status: 'fail',
        httpStatus: null,
        elapsedMs: 0,
        errorMarkersFound: [],
        failureReason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 5. Optional browser-vs-crawler User-Agent diff (catches WAF/CDN bot rules disagreeing with robots.txt)
  const compareCrawlers = resolveCompareCrawlers(options.compareUserAgents);
  const uaDiffs: UaDiffEntry[] = [];
  if (compareCrawlers.length > 0) {
    for (const route of routes) {
      const normalizedRoute = route.startsWith('/') ? route : `/${route}`;
      const targetUrl = `${normalizedBase}${normalizedRoute}`;
      let browserStatus: number | null = null;
      let browserTitle: string | null = null;
      let browserCanonical: string | null = null;
      let browserChallenge = false;
      let browserErr: string | null = null;
      try {
        const bRes = await safeFetchText(targetUrl, {
          ...fetchOptions,
          userAgent: DEFAULT_BROWSER_USER_AGENT,
        });
        browserStatus = bRes.status;
        browserTitle = extractTitle(bRes.text, bRes.contentType);
        browserCanonical = extractCanonicalHref(bRes.text);
        browserChallenge = detectBotChallenge(bRes.text, bRes.cfMitigated);
      } catch (err) {
        browserErr = err instanceof Error ? err.message : String(err);
      }

      for (const crawler of compareCrawlers) {
        const started = Date.now();
        try {
          const cRes = await safeFetchText(targetUrl, {
            ...fetchOptions,
            userAgent: crawler.userAgent,
          });
          const crawlerIsMarkdown = isMarkdownContentType(cRes.contentType);
          const crawlerTitle = extractTitle(cRes.text, cRes.contentType);
          const crawlerCanonical = crawlerIsMarkdown
            ? extractMarkdownFrontmatter(cRes.text).fields.canonical ?? null
            : extractCanonicalHref(cRes.text);
          const crawlerChallenge = detectBotChallenge(cRes.text, cRes.cfMitigated);
          const reasons: string[] = [];
          let inconclusive = false;

          if (browserErr) {
            reasons.push(`browser baseline failed: ${browserErr}`);
          } else if (browserChallenge) {
            inconclusive = true;
            reasons.push(
              `Could not check: bot challenge blocked browser baseline (HTTP ${browserStatus})`
            );
          } else {
            if (browserStatus !== cRes.status) {
              reasons.push(`status diff: browser=${browserStatus} vs ${crawler.name}=${cRes.status}`);
            }
            if (crawlerChallenge) {
              reasons.push(`${crawler.name} received bot challenge/block page while browser did not`);
            }
            if (browserStatus === 200 && cRes.status === 200 && !crawlerChallenge) {
              if (browserTitle && !crawlerTitle) {
                reasons.push(
                  crawlerIsMarkdown
                    ? `${crawler.name} missing title in Markdown response (browser="${browserTitle}")`
                    : `${crawler.name} missing <title> (browser="${browserTitle}")`
                );
              } else if (browserTitle && crawlerTitle && browserTitle !== crawlerTitle) {
                reasons.push(`title diff: browser="${browserTitle}" vs ${crawler.name}="${crawlerTitle}"`);
              }
              if (browserCanonical && crawlerCanonical && browserCanonical !== crawlerCanonical) {
                reasons.push(`canonical diff: browser="${browserCanonical}" vs ${crawler.name}="${crawlerCanonical}"`);
              }
            }
          }

          const diff: UaDiffEntry = {
            url: targetUrl,
            crawler: crawler.name,
            crawlerUserAgent: crawler.userAgent,
            crawlerContentType: cRes.contentType,
            browserStatus,
            crawlerStatus: cRes.status,
            browserTitle,
            crawlerTitle,
            browserCanonical,
            crawlerCanonical,
            challengeDetected: crawlerChallenge || browserChallenge,
            ...(inconclusive ? { inconclusive: true } : {}),
            diverged: !inconclusive && reasons.length > 0,
            reasons,
          };
          uaDiffs.push(diff);
          const ok = !inconclusive && !diff.diverged;
          checks.push({
            url: `${targetUrl} [ua:${crawler.name}]`,
            kind: 'ua-diff',
            ok,
            status: inconclusive ? 'inconclusive' : ok ? 'pass' : 'fail',
            ...(inconclusive ? { blockedByBotCheck: true } : {}),
            httpStatus: cRes.status,
            elapsedMs: cRes.elapsedMs,
            uaDiff: diff,
            errorMarkersFound: [],
            failureReason: !ok ? reasons.join('; ') : undefined,
          });
        } catch (err) {
          hadNetworkFailure = true;
          const msg = err instanceof Error ? err.message : String(err);
          const diff: UaDiffEntry = {
            url: targetUrl,
            crawler: crawler.name,
            crawlerUserAgent: crawler.userAgent,
            browserStatus,
            crawlerStatus: null,
            browserTitle,
            crawlerTitle: null,
            browserCanonical,
            crawlerCanonical: null,
            challengeDetected: false,
            diverged: true,
            reasons: [`${crawler.name} fetch failed: ${msg}`],
          };
          uaDiffs.push(diff);
          checks.push({
            url: `${targetUrl} [ua:${crawler.name}]`,
            kind: 'ua-diff',
            ok: false,
            status: 'fail',
            httpStatus: null,
            elapsedMs: Date.now() - started,
            uaDiff: diff,
            errorMarkersFound: [],
            failureReason: `${crawler.name} fetch failed: ${msg}`,
          });
        }
      }
    }
  }

  const passedCount = checks.filter((c) => c.ok).length;
  const inconclusiveCount = checks.filter((c) => c.status === 'inconclusive').length;
  const failedCount = checks.length - passedCount - inconclusiveCount;
  const passed = passedCount === checks.length;
  const state: LaneState = passed
    ? 'CLOSED_VERIFIED'
    : (hadNetworkFailure && passedCount === 0) || (failedCount === 0 && inconclusiveCount > 0)
      ? 'BLOCKED'
      : 'FIXED_UNVERIFIED';

  const failingSummary = checks
    .filter((c) => !c.ok)
    .map((c) => `${c.url}: ${c.failureReason}`)
    .join(' | ');

  const summary = passed
    ? `All ${checks.length} live checks passed on ${normalizedBase}.`
    : inconclusiveCount > 0
      ? `${passedCount}/${checks.length} checks passed on ${normalizedBase} (${inconclusiveCount} could not be checked due to bot challenge, ${failedCount} failed).`
      : `${passedCount}/${checks.length} checks passed on ${normalizedBase}.`;

  const receipt = createLaneResult({
    laneId: 'verify',
    siteUrl: normalizedBase,
    state,
    summary,
    score: Math.round((passedCount / Math.max(1, checks.length)) * 100),
    findingsCount: checks.length - passedCount,
    evidence: {
      checkedUrls: checks.map((c) => ({
        url: c.url,
        kind: c.kind,
        httpStatus: c.httpStatus,
        ok: c.ok,
        status: c.status ?? (c.ok ? 'pass' : 'fail'),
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
    ...(uaDiffs.length > 0 ? { uaDiffs } : {}),
    receipt,
  };
}
