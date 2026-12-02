import fs from 'node:fs';
import path from 'node:path';
import type { WisConfig } from '../config.js';
import { resolveRealPath } from '../safe-fs.js';

export type FindingSeverity = 'error' | 'warning' | 'info';

export interface SeoFinding {
  severity: FindingSeverity;
  code: string;
  file: string;
  message: string;
  action: string;
}

export interface PageSeoInventory {
  file: string;
  route: string;
  title: string | null;
  titleLength: number;
  metaDescription: string | null;
  metaDescriptionLength: number;
  canonical: string | null;
  h1s: string[];
  headings: Array<{ level: number; text: string }>;
  internalLinks: string[];
  brokenLocalLinks: string[];
  jsonLdTypes: string[];
  /** True when the page opts out of indexing (robots meta tag, frontmatter, or framework metadata). */
  noindex?: boolean;
}

export interface SeoAuditReport {
  siteName: string;
  siteUrl: string;
  scannedAt: string;
  score: number;
  pagesScanned: number;
  hasSitemap: boolean;
  hasRobotsTxt: boolean;
  pages: PageSeoInventory[];
  findings: SeoFinding[];
  recommendations: string[];
}

const MAX_SCAN_FILE_BYTES = 512 * 1024;
const MAX_AVG_LINE_LENGTH = 4000;

const PAGE_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.jsx',
  '.tsx',
  '.mdx',
  '.md',
  '.astro',
  '.svelte',
  '.svx',
]);
const APP_ROUTER_PAGE_EXTENSIONS = new Set(['.tsx', '.jsx', '.mdx']);
const PAGES_ROUTER_EXTENSIONS = new Set(['.tsx', '.jsx', '.mdx', '.astro', '.html', '.htm']);
const SVELTEKIT_PAGE_EXTENSIONS = new Set(['.svelte', '.svx', '.md']);
const HTML_EXTENSIONS = new Set(['.html', '.htm']);

const NON_PAGE_DIRS = new Set(['components', 'lib', 'utils', 'hooks', 'layouts', 'styles']);
const PAGES_ROUTER_EXCLUDED_BASES = new Set(['_app', '_document', '_error', '404', '500']);

function shouldIgnoreDirName(name: string, ignorePaths: string[]): boolean {
  return ignorePaths.includes(name) || name.startsWith('.');
}

function isMinifiedText(text: string): boolean {
  if (text.length <= MAX_AVG_LINE_LENGTH) return false;
  const lineCount = (text.match(/\n/g)?.length ?? 0) + 1;
  return text.length / lineCount > MAX_AVG_LINE_LENGTH;
}

interface WalkState {
  /** Canonical project root; entries that resolve outside it through symlinks are skipped. */
  realRoot: string;
  ignorePaths: string[];
  seenRealDirs: Set<string>;
  seenRealFiles: Set<string>;
  collected: string[];
}

function safeRealpathAndStat(targetPath: string): { real: string; stat: fs.Stats } | null {
  try {
    const lstat = fs.lstatSync(targetPath);
    const real = lstat.isSymbolicLink() ? fs.realpathSync(targetPath) : fs.realpathSync(targetPath);
    const stat = lstat.isSymbolicLink() ? fs.statSync(real) : lstat;
    return { real, stat };
  } catch {
    return null;
  }
}

function isRealPathInside(realRoot: string, real: string): boolean {
  const rel = path.relative(realRoot, real);
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

function walkDirectorySafe(
  dir: string,
  state: WalkState,
  onFile: (absFile: string, stat: fs.Stats) => void,
  skipDirNames: Set<string> = new Set()
): void {
  const dirInfo = safeRealpathAndStat(dir);
  if (!dirInfo || !dirInfo.stat.isDirectory()) return;
  if (!isRealPathInside(state.realRoot, dirInfo.real)) return;
  if (state.seenRealDirs.has(dirInfo.real)) return;
  state.seenRealDirs.add(dirInfo.real);

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (shouldIgnoreDirName(entry.name, state.ignorePaths)) continue;
    const full = path.join(dir, entry.name);
    const info = safeRealpathAndStat(full);
    if (!info) continue;
    if (!isRealPathInside(state.realRoot, info.real)) continue;

    if (info.stat.isDirectory()) {
      if (skipDirNames.has(entry.name)) continue;
      walkDirectorySafe(full, state, onFile, skipDirNames);
    } else if (info.stat.isFile()) {
      if (info.stat.size > MAX_SCAN_FILE_BYTES) continue;
      if (state.seenRealFiles.has(info.real)) continue;
      onFile(full, info.stat);
    }
  }
}

const SVELTEKIT_MARKER_RE = /^\+(?:page|layout|server|error)(?:[.@]|$)/;

/**
 * A `routes/` folder alone does not prove SvelteKit (React Router, TanStack
 * Router, and Express projects use the same name), so look for a Svelte config
 * file or a `+page` / `+layout` file before applying `+page`-only discovery.
 */
function detectSvelteKitProject(resolvedRoot: string): boolean {
  for (const name of ['svelte.config.js', 'svelte.config.ts', 'svelte.config.mjs', 'svelte.config.cjs']) {
    if (fs.existsSync(path.join(resolvedRoot, name))) return true;
  }
  for (const routesDir of [path.join(resolvedRoot, 'src', 'routes'), path.join(resolvedRoot, 'routes')]) {
    const pending: Array<{ dir: string; depth: number }> = [{ dir: routesDir, depth: 0 }];
    let inspected = 0;
    while (pending.length > 0 && inspected < 400) {
      const { dir, depth } = pending.shift() as { dir: string; depth: number };
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        inspected += 1;
        if (entry.isFile() && SVELTEKIT_MARKER_RE.test(entry.name)) return true;
        if (entry.isDirectory() && depth < 3 && !entry.name.startsWith('.')) {
          pending.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
        }
      }
    }
  }
  return false;
}

function isFrameworkPageFile(relPosix: string, ext: string, svelteKit = true): boolean {
  const segments = relPosix.split('/');
  const filename = segments[segments.length - 1] ?? '';
  const baseName = filename.slice(0, filename.length - ext.length);

  // Next.js App Router: app/**/page.{tsx,jsx,mdx} or src/app/**/page.{tsx,jsx,mdx}
  const inAppRouter =
    segments[0] === 'app' || (segments[0] === 'src' && segments[1] === 'app');
  if (inAppRouter) {
    if (segments.includes('api') || segments.some((s) => NON_PAGE_DIRS.has(s))) {
      return false;
    }
    return baseName === 'page' && APP_ROUTER_PAGE_EXTENSIONS.has(ext);
  }

  // SvelteKit routes: src/routes/**/+page.{svelte,svx,md} or routes/**/+page.{svelte,svx,md}
  const inSvelteRoutes =
    svelteKit && (segments[0] === 'routes' || (segments[0] === 'src' && segments[1] === 'routes'));
  if (inSvelteRoutes) {
    if (segments.includes('api') || segments.some((s) => NON_PAGE_DIRS.has(s))) {
      return false;
    }
    // +page.svelte, plus layout-reset variants such as +page@.svelte and +page@(app).svelte
    return /^\+page(?:@.*)?$/.test(baseName) && SVELTEKIT_PAGE_EXTENSIONS.has(ext);
  }

  // Next.js Pages Router & Astro pages: pages/** or src/pages/**
  const inPagesRouter =
    segments[0] === 'pages' || (segments[0] === 'src' && segments[1] === 'pages');
  if (inPagesRouter) {
    const subSegments = segments[0] === 'src' ? segments.slice(2) : segments.slice(1);
    if (subSegments[0] === 'api' || subSegments.some((s) => NON_PAGE_DIRS.has(s))) {
      return false;
    }
    if (baseName.startsWith('_') || PAGES_ROUTER_EXCLUDED_BASES.has(baseName)) {
      return false;
    }
    return PAGES_ROUTER_EXTENSIONS.has(ext);
  }

  // Skip non-page helper directories anywhere under src/
  if (segments.some((s) => NON_PAGE_DIRS.has(s))) {
    return false;
  }

  // Skip .astro / .svelte / .svx files outside framework route folders
  if (ext === '.astro' || ext === '.svelte' || ext === '.svx') {
    return false;
  }

  // Ignore generated WIS dashboard artifact
  if (filename === 'wis-dashboard.html') {
    return false;
  }

  return PAGE_EXTENSIONS.has(ext);
}

export function discoverSitePageFiles(rootDir: string, config: WisConfig): string[] {
  const resolvedRoot = path.resolve(rootDir);
  const realRoot = resolveRealPath(resolvedRoot);
  const state: WalkState = {
    realRoot,
    ignorePaths: config.qualityGates.ignorePaths,
    seenRealDirs: new Set<string>(),
    seenRealFiles: new Set<string>(),
    collected: [],
  };

  const hasAppDir =
    fs.existsSync(path.join(resolvedRoot, 'app')) ||
    fs.existsSync(path.join(resolvedRoot, 'src', 'app'));
  const hasPagesDir =
    fs.existsSync(path.join(resolvedRoot, 'pages')) ||
    fs.existsSync(path.join(resolvedRoot, 'src', 'pages'));
  const hasSvelteRoutesDir =
    fs.existsSync(path.join(resolvedRoot, 'routes')) ||
    fs.existsSync(path.join(resolvedRoot, 'src', 'routes'));
  const svelteKit = hasSvelteRoutesDir && detectSvelteKitProject(resolvedRoot);

  const addIfEligible = (absFile: string): void => {
    const ext = path.extname(absFile).toLowerCase();
    const relPosix = path.relative(resolvedRoot, absFile).split(path.sep).join('/');
    if (!isFrameworkPageFile(relPosix, ext, svelteKit)) return;

    // If a repo uses Next.js src/app, Astro/Next src/pages, or SvelteKit src/routes, avoid treating loose helper TSX/JSX in src/ root as pages
    if ((hasAppDir || hasPagesDir || hasSvelteRoutesDir) && relPosix.startsWith('src/')) {
      const isUnderFrameworkDir =
        relPosix.startsWith('src/app/') ||
        relPosix.startsWith('src/pages/') ||
        relPosix.startsWith('src/routes/');
      if (!isUnderFrameworkDir && (ext === '.tsx' || ext === '.jsx')) {
        return;
      }
    }

    const info = safeRealpathAndStat(absFile);
    if (!info || state.seenRealFiles.has(info.real)) return;
    state.seenRealFiles.add(info.real);
    state.collected.push(absFile);
  };

  for (const dirRel of config.contentDirs) {
    const abs = path.resolve(resolvedRoot, dirRel);
    walkDirectorySafe(abs, state, (file) => addIfEligible(file), NON_PAGE_DIRS);
  }

  // Fallback: recursively discover HTML files under rootDir if no contentDirs yielded pages
  if (state.collected.length === 0 && fs.existsSync(resolvedRoot)) {
    const fallbackState: WalkState = {
      realRoot,
      ignorePaths: config.qualityGates.ignorePaths,
      seenRealDirs: new Set<string>(),
      seenRealFiles: state.seenRealFiles,
      collected: state.collected,
    };
    walkDirectorySafe(resolvedRoot, fallbackState, (file) => {
      const ext = path.extname(file).toLowerCase();
      if (!HTML_EXTENSIONS.has(ext)) return;
      if (path.basename(file) === 'wis-dashboard.html') return;
      const info = safeRealpathAndStat(file);
      if (!info || fallbackState.seenRealFiles.has(info.real)) return;
      fallbackState.seenRealFiles.add(info.real);
      fallbackState.collected.push(file);
    });
  }

  return state.collected.sort();
}

export function inferRouteFromFile(filePath: string, rootDir: string, config: WisConfig): string {
  const rel = path.relative(rootDir, filePath).split(path.sep).join('/');
  let stripped = rel;

  // Strip longest matching framework or contentDir prefix first
  const prefixes = [
    'src/routes/',
    'src/pages/',
    'src/app/',
    'routes/',
    'pages/',
    'app/',
    ...config.contentDirs
      .map((d) => d.replace(/^\/+|\/+$/g, ''))
      .filter((d) => d && d !== '.')
      .map((d) => `${d}/`),
  ].sort((a, b) => b.length - a.length);

  for (const prefix of prefixes) {
    if (stripped.startsWith(prefix)) {
      stripped = stripped.slice(prefix.length);
      break;
    }
  }

  // Strip Next.js and SvelteKit route group segments like (marketing)/
  stripped = stripped.replace(/(^|\/)\([^/]+\)(?=\/|$)/g, '$1').replace(/^\/+/, '');
  stripped = stripped.replace(/\.(html|htm|tsx|jsx|mdx|md|astro|svelte|svx)$/i, '');
  stripped = stripped.replace(/(^|\/)(index|page|\+page(?:@[^/]*)?)$/i, '$1');
  stripped = stripped.replace(/\/+$/, '');
  return stripped ? `/${stripped}` : '/';
}

function stripTags(raw: string): string {
  return raw.replace(/<[^>]{1,300}>/g, ' ').replace(/\s+/g, ' ').trim();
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

function parseFrontmatter(text: string): Record<string, string> {
  const match = text.match(/^---\r?\n([\s\S]{0,16384}?)\r?\n---/);
  if (!match) return {};
  const result: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.+)$/);
    if (kv) {
      result[kv[1].toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, '');
    }
  }
  return result;
}

function extractTitle(text: string, frontmatter: Record<string, string>): string | null {
  const htmlMatch = text.match(/<title[^>]{0,200}>([\s\S]{1,300}?)<\/title>/i);
  if (htmlMatch) {
    const raw = stripTags(htmlMatch[1]);
    if (raw && !/^\{[^}]+\}$/.test(raw)) return raw;
  }
  if (frontmatter.title) return frontmatter.title;

  // Next.js App Router metadata = { title: { default: '...' } } or { absolute: '...' }
  const nextTitleObjMatch = text.match(
    /\btitle\s*:\s*\{[^{}]{0,300}\b(?:default|absolute)\s*:\s*["'`]([^"'`\n]{1,160})["'`]/
  );
  if (nextTitleObjMatch) return nextTitleObjMatch[1].trim();

  const metaObjMatch = text.match(/\btitle\s*:\s*["'`]([^"'`\n]{3,160})["'`]/);
  if (metaObjMatch) return metaObjMatch[1].trim();

  const constTitleMatch = text.match(
    /\bconst\s+(?:pageTitle|title)\s*=\s*["'`]([^"'`\n]{3,160})["'`]/
  );
  if (constTitleMatch) return constTitleMatch[1].trim();

  return null;
}

function extractMetaDescription(text: string, frontmatter: Record<string, string>): string | null {
  const metaRe = /<meta\b([^>]{1,500})>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaRe.exec(text)) !== null) {
    const attrs = parseTagAttributes(match[1]);
    if (attrs.name?.toLowerCase() === 'description' && attrs.content) {
      const val = attrs.content.trim();
      if (val && !/^\{[^}]+\}$/.test(val)) return val;
    }
  }
  if (frontmatter.description) return frontmatter.description;
  const metaObjMatch = text.match(/\bdescription\s*:\s*["'`]([^"'`\n]{10,260})["'`]/);
  if (metaObjMatch) return metaObjMatch[1].trim();
  const constDescMatch = text.match(
    /\bconst\s+(?:pageDescription|description)\s*=\s*["'`]([^"'`\n]{10,260})["'`]/
  );
  if (constDescMatch) return constDescMatch[1].trim();
  return null;
}

function extractCanonical(text: string, frontmatter: Record<string, string>): string | null {
  const linkRe = /<link\b([^>]{1,500})>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRe.exec(text)) !== null) {
    const attrs = parseTagAttributes(match[1]);
    if (attrs.rel?.toLowerCase().split(/\s+/).includes('canonical') && attrs.href) {
      const val = attrs.href.trim();
      if (val && !/^\{[^}]+\}$/.test(val)) return val;
    }
  }
  if (frontmatter.canonical) return frontmatter.canonical;
  const altCanonical = text.match(/\bcanonical\s*:\s*["'`]([^"'`\n]{1,300})["'`]/);
  if (altCanonical) return altCanonical[1].trim();
  return null;
}

function extractHeadings(text: string, ext: string): Array<{ level: number; text: string }> {
  const headings: Array<{ level: number; text: string }> = [];
  const htmlRe = /<h([1-6])\b[^>]{0,200}>([\s\S]{0,500}?)<\/h\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = htmlRe.exec(text)) !== null) {
    const clean = stripTags(match[2]);
    if (clean) headings.push({ level: Number(match[1]), text: clean });
  }

  if (ext === '.md' || ext === '.mdx') {
    const withoutFrontmatter = text.replace(/^---\r?\n[\s\S]{0,16384}?\r?\n---/, '');
    for (const line of withoutFrontmatter.split(/\r?\n/)) {
      const mdMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (mdMatch) {
        headings.push({ level: mdMatch[1].length, text: mdMatch[2].trim() });
      }
    }
  }
  return headings;
}

function extractJsonLdTypes(text: string): string[] {
  const types: string[] = [];
  const re =
    /<script\b[^>]{0,200}type\s*=\s*(?:"application\/ld\+json"|'application\/ld\+json'|application\/ld\+json)[^>]{0,200}>([\s\S]{0,100000}?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim()) as
        | Record<string, unknown>
        | Array<Record<string, unknown>>;
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (typeof item['@type'] === 'string') {
          types.push(item['@type']);
        } else if (Array.isArray(item['@type'])) {
          for (const t of item['@type']) {
            if (typeof t === 'string') types.push(t);
          }
        }
        if (Array.isArray(item['@graph'])) {
          for (const node of item['@graph'] as Array<Record<string, unknown>>) {
            if (typeof node['@type'] === 'string') types.push(node['@type']);
          }
        }
      }
    } catch {
      types.push('InvalidJsonLd');
    }
  }
  return types;
}

function detectNoindex(text: string, frontmatter: Record<string, string>): boolean {
  const metaRe = /<meta\b([^>]{1,500})>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaRe.exec(text)) !== null) {
    const attrs = parseTagAttributes(match[1]);
    const name = attrs.name?.toLowerCase();
    if ((name === 'robots' || name === 'googlebot') && /\bnoindex\b/i.test(attrs.content ?? '')) {
      return true;
    }
  }
  if (/\bnoindex\b/i.test(frontmatter.robots ?? '') || frontmatter.noindex === 'true') {
    return true;
  }
  // Next.js metadata: robots: { index: false } or robots: 'noindex, nofollow'
  if (/\brobots\s*:\s*\{[^{}]{0,200}\bindex\s*:\s*false\b/.test(text)) return true;
  if (/\brobots\s*:\s*["'`][^"'`\n]{0,80}\bnoindex\b/i.test(text)) return true;
  return false;
}

/** True for static error pages such as `/404` and `/500`, which never belong in an index. */
export function isErrorPageRoute(route: string): boolean {
  const segments = route.split('/').filter(Boolean);
  const last = segments[segments.length - 1] ?? '';
  return last === '404' || last === '500';
}

/**
 * True for routes that map to exactly one URL. Dynamic templates (`/blog/[slug]`)
 * and parallel/private segments (`@modal`, `_partials`) are not concrete.
 */
export function isConcreteRoute(route: string): boolean {
  if (/[[\]*]/.test(route)) return false;
  const segments = route.split('/').filter(Boolean);
  return !segments.some(
    (seg) => seg.startsWith('@') || seg.startsWith('_') || seg.startsWith('(.')
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export type DynamicRouteMatcher = (pathname: string) => boolean;

type RouteToken =
  | { kind: 'static'; value: string }
  | { kind: 'param'; pattern: RegExp | null }
  | { kind: 'optional' }
  | { kind: 'rest' };

const MAX_DYNAMIC_ROUTE_SEGMENTS = 40;
const MAX_HREF_SEGMENTS = 100;

function tokenizeDynamicRoute(route: string): RouteToken[] | null {
  const segments = route.split('/').filter(Boolean);
  if (segments.length === 0 || segments.length > MAX_DYNAMIC_ROUTE_SEGMENTS) return null;

  return segments.map((seg): RouteToken => {
    if (/^\[{1,2}\.\.\.[^\]]+\]{1,2}$/.test(seg)) return { kind: 'rest' };
    if (/^\[\[[^\]]+\]\]$/.test(seg)) return { kind: 'optional' };
    if (!seg.includes('[')) return { kind: 'static', value: seg };
    if (/^\[[^\]]+\]$/.test(seg)) return { kind: 'param', pattern: null };

    // Mixed segment such as `post-[id]` or `[year]-[month]`
    const parts = seg.split(/(\[[^\]]+\])/).filter(Boolean);
    const paramCount = parts.filter((part) => part.startsWith('[')).length;
    if (paramCount > 2) return { kind: 'param', pattern: null }; // keep per-segment matching cheap
    let source = '';
    let lastWasParam = false;
    for (const part of parts) {
      if (part.startsWith('[')) {
        if (!lastWasParam) source += '[^/]+';
        lastWasParam = true;
      } else {
        source += escapeRegExp(part);
        lastWasParam = false;
      }
    }
    try {
      return { kind: 'param', pattern: new RegExp(`^${source}$`) };
    } catch {
      return { kind: 'param', pattern: null };
    }
  });
}

function matchRouteTokens(tokens: RouteToken[], hrefSegments: string[]): boolean {
  const width = hrefSegments.length + 1;
  const memo = new Int8Array((tokens.length + 1) * width); // 0 unknown, 1 match, -1 no match

  const visit = (i: number, j: number): boolean => {
    const key = i * width + j;
    if (memo[key] !== 0) return memo[key] === 1;
    let result = false;
    if (i === tokens.length) {
      result = j === hrefSegments.length;
    } else {
      const token = tokens[i];
      if (token.kind === 'static') {
        result = j < hrefSegments.length && hrefSegments[j] === token.value && visit(i + 1, j + 1);
      } else if (token.kind === 'param') {
        result =
          j < hrefSegments.length &&
          (token.pattern === null || token.pattern.test(hrefSegments[j])) &&
          visit(i + 1, j + 1);
      } else if (token.kind === 'optional') {
        result = visit(i + 1, j) || (j < hrefSegments.length && visit(i + 1, j + 1));
      } else {
        for (let k = j; k <= hrefSegments.length && !result; k += 1) {
          result = visit(i + 1, k);
        }
      }
    }
    memo[key] = result ? 1 : -1;
    return result;
  };

  return visit(0, 0);
}

/**
 * Turns framework dynamic routes (`/blog/[slug]`, `/docs/[...path]`, `/[[lang]]/about`)
 * into pathname matchers so links to generated pages are not reported as broken.
 * Matching walks path segments with a memo table, so cost is bounded by
 * route segments x href segments regardless of how the route is written.
 */
export function buildDynamicRouteMatchers(routes: Iterable<string>): DynamicRouteMatcher[] {
  const matchers: DynamicRouteMatcher[] = [];
  for (const route of routes) {
    if (!route.includes('[')) continue;
    const tokens = tokenizeDynamicRoute(route);
    if (!tokens) continue;
    matchers.push((pathname: string): boolean => {
      const hrefSegments = pathname.split('/').filter(Boolean);
      if (hrefSegments.length > MAX_HREF_SEGMENTS) return false;
      return matchRouteTokens(tokens, hrefSegments);
    });
  }
  return matchers;
}

function isInternalCandidateHref(href: string | undefined): href is string {
  if (!href) return false;
  const trimmed = href.trim();
  if (
    !trimmed ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('tel:') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('javascript:') ||
    trimmed.startsWith('{')
  ) {
    return false;
  }
  return true;
}

function extractInternalLinks(text: string, ext: string): string[] {
  const links: string[] = [];
  // Match both HTML <a href="..."> and JSX/Astro/Svelte <Link href="...">
  const tagRe = /<(?:a|Link)\b([^>]{1,500})>/g;
  const htmlAnchorRe = /<a\b([^>]{1,500})>/gi;

  const seenTags = new Set<number>();
  for (const re of [htmlAnchorRe, tagRe]) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      if (seenTags.has(match.index)) continue;
      seenTags.add(match.index);
      const attrs = parseTagAttributes(match[1]);
      const href = attrs.href?.trim();
      if (isInternalCandidateHref(href)) {
        links.push(href);
      }
    }
  }

  // Also extract Markdown links [label](/path) in .md / .mdx / .svx files (skipping images ![...] and code fences)
  if (ext === '.md' || ext === '.mdx' || ext === '.svx') {
    let fence: string | null = null;
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trimStart();
      const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
      if (fenceMatch) {
        if (!fence) fence = fenceMatch[1][0];
        else if (fenceMatch[1][0] === fence) fence = null;
        continue;
      }
      if (fence) continue;

      const withoutInlineCode = line.replace(/`[^`]{0,300}`/g, ' ');
      const mdLinkRe = /(?<!\!)\[[^\]]{1,200}\]\(([^)\s"']{1,300})(?:\s+["'][^"']{0,200}["'])?\)/g;
      let mdMatch: RegExpExecArray | null;
      while ((mdMatch = mdLinkRe.exec(withoutInlineCode)) !== null) {
        const href = mdMatch[1]?.trim();
        if (isInternalCandidateHref(href)) {
          links.push(href);
        }
      }
    }
  }

  return Array.from(new Set(links));
}

function staysInside(parentDir: string, candidate: string): boolean {
  const rel = path.relative(parentDir, candidate);
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

function resolveLocalLinkExists(
  href: string,
  sourceFile: string,
  rootDir: string,
  publicDirAbs: string,
  knownRoutes: Set<string>,
  dynamicMatchers: DynamicRouteMatcher[] = []
): boolean {
  let cleanHref = href.split('#')[0].split('?')[0];
  try {
    // Hrefs are percent-encoded on the wire while routes come from file names
    cleanHref = decodeURI(cleanHref);
  } catch {
    // Malformed escape sequence: compare the raw value
  }
  if (!cleanHref || cleanHref === '/') return true;

  if (cleanHref.startsWith('/')) {
    // /about/, /about.html, and /about/index.html all address the /about route
    const normalizedRoute =
      cleanHref
        .replace(/\.html?$/i, '')
        .replace(/\/index$/i, '')
        .replace(/\/+$/, '') || '/';
    if (knownRoutes.has(normalizedRoute) || knownRoutes.has(cleanHref)) {
      return true;
    }
    if (dynamicMatchers.some((matches) => matches(normalizedRoute))) {
      return true;
    }
    const pubCandidate = path.join(publicDirAbs, cleanHref.slice(1));
    if (staysInside(publicDirAbs, pubCandidate) && fs.existsSync(pubCandidate)) return true;
    const rootCandidate = path.join(rootDir, cleanHref.slice(1));
    if (staysInside(rootDir, rootCandidate) && fs.existsSync(rootCandidate)) return true;
    return false;
  }

  const relativeCandidate = path.resolve(path.dirname(sourceFile), cleanHref);
  // `../` hrefs must not probe for files outside the project
  if (!staysInside(rootDir, relativeCandidate)) return false;
  if (fs.existsSync(relativeCandidate)) return true;
  if (fs.existsSync(`${relativeCandidate}.html`)) return true;
  return false;
}

export function runSeoAudit(rootDir: string, config: WisConfig): SeoAuditReport {
  const resolvedRoot = path.resolve(rootDir);
  const publicDirAbs = path.join(resolvedRoot, config.publicDir);
  const files = discoverSitePageFiles(resolvedRoot, config);

  const hasSitemap =
    fs.existsSync(path.join(publicDirAbs, 'sitemap.xml')) ||
    fs.existsSync(path.join(resolvedRoot, 'sitemap.xml'));
  const hasRobotsTxt =
    fs.existsSync(path.join(publicDirAbs, 'robots.txt')) ||
    fs.existsSync(path.join(resolvedRoot, 'robots.txt'));

  const knownRoutes = new Set<string>(config.routes);
  const fileRoutes = new Map<string, string>();
  for (const file of files) {
    const route = inferRouteFromFile(file, resolvedRoot, config);
    fileRoutes.set(file, route);
    knownRoutes.add(route);
  }

  const dynamicMatchers = buildDynamicRouteMatchers(knownRoutes);
  let siteOrigin: string | null = null;
  try {
    siteOrigin = new URL(config.siteUrl).origin;
  } catch {
    siteOrigin = null;
  }
  const crossOriginCanonicalFiles: string[] = [];

  const findings: SeoFinding[] = [];
  const pages: PageSeoInventory[] = [];

  if (!hasSitemap) {
    findings.push({
      severity: 'warning',
      code: 'missing_sitemap',
      file: path.join(config.publicDir, 'sitemap.xml'),
      message: 'No sitemap.xml found in public directory or repository root.',
      action: 'Generate public/sitemap.xml listing canonical production URLs.',
    });
  }

  if (!hasRobotsTxt) {
    findings.push({
      severity: 'error',
      code: 'missing_robots_txt',
      file: path.join(config.publicDir, 'robots.txt'),
      message: 'No robots.txt found in public directory or repository root.',
      action: 'Run `wis aeo-init` to generate a train-vs-cite robots.txt with sitemap pointer.',
    });
  }

  const seenTitles = new Map<string, string>();

  for (const file of files) {
    const relFile = path.relative(resolvedRoot, file);
    const ext = path.extname(file).toLowerCase();
    const text = fs.readFileSync(file, 'utf8');
    if (isMinifiedText(text)) continue;

    const frontmatter = parseFrontmatter(text);
    const route = fileRoutes.get(file) ?? '/';

    const title = extractTitle(text, frontmatter);
    const metaDescription = extractMetaDescription(text, frontmatter);
    const canonical = extractCanonical(text, frontmatter);
    const headings = extractHeadings(text, ext);
    const h1s = headings.filter((h) => h.level === 1).map((h) => h.text);
    const internalLinks = extractInternalLinks(text, ext);
    const jsonLdTypes = extractJsonLdTypes(text);

    const brokenLocalLinks = internalLinks.filter(
      (href) =>
        !resolveLocalLinkExists(href, file, resolvedRoot, publicDirAbs, knownRoutes, dynamicMatchers)
    );
    const noindex = detectNoindex(text, frontmatter);

    if (!title) {
      findings.push({
        severity: 'error',
        code: 'missing_title',
        file: relFile,
        message: 'Page is missing a <title> tag or metadata title.',
        action: 'Add a unique 30 to 60 character <title> summarizing the page topic.',
      });
    } else {
      if (title.length < 15 || title.length > 65) {
        findings.push({
          severity: 'warning',
          code: 'title_length',
          file: relFile,
          message: `Title length is ${title.length} chars (target 15 to 65 chars).`,
          action: 'Tighten or expand the title so search results do not truncate it.',
        });
      }
      const key = title.toLowerCase();
      if (seenTitles.has(key)) {
        findings.push({
          severity: 'warning',
          code: 'duplicate_title',
          file: relFile,
          message: `Duplicate title "${title}" also used in ${seenTitles.get(key)}.`,
          action: 'Give every indexable page a distinct title.',
        });
      } else {
        seenTitles.set(key, relFile);
      }
    }

    if (!metaDescription) {
      findings.push({
        severity: 'error',
        code: 'missing_meta_description',
        file: relFile,
        message: 'Page is missing a meta description.',
        action: 'Add a 70 to 160 character <meta name="description"> summarizing value.',
      });
    } else if (metaDescription.length < 50 || metaDescription.length > 165) {
      findings.push({
        severity: 'warning',
        code: 'meta_description_length',
        file: relFile,
        message: `Meta description is ${metaDescription.length} chars (target 50 to 165 chars).`,
        action: 'Adjust meta description length for clear SERP snippets.',
      });
    }

    if (!canonical) {
      findings.push({
        severity: 'warning',
        code: 'missing_canonical',
        file: relFile,
        message: 'Page is missing a canonical link tag.',
        action: `Add <link rel="canonical" href="${config.siteUrl}${route === '/' ? '/' : route}">.`,
      });
    } else if (!/^https?:\/\//i.test(canonical)) {
      findings.push({
        severity: 'warning',
        code: 'relative_canonical',
        file: relFile,
        message: `Canonical tag "${canonical}" is relative rather than an absolute URL.`,
        action: `Use a full absolute canonical URL starting with ${config.siteUrl}.`,
      });
    } else if (siteOrigin) {
      try {
        if (new URL(canonical).origin !== siteOrigin) crossOriginCanonicalFiles.push(relFile);
      } catch {
        // Unparseable canonical values are left to the live verify step
      }
    }

    if (h1s.length === 0) {
      findings.push({
        severity: 'error',
        code: 'missing_h1',
        file: relFile,
        message: 'Page has no <h1> heading.',
        action: 'Add one clear <h1> heading matching the page intent.',
      });
    } else if (h1s.length > 1) {
      findings.push({
        severity: 'warning',
        code: 'multiple_h1',
        file: relFile,
        message: `Page has ${h1s.length} <h1> headings (expected 1).`,
        action: 'Keep a single primary <h1> and demote secondary section headers to <h2>.',
      });
    }

    // Check heading hierarchy jumps (e.g. H1 -> H3 without H2)
    for (let i = 1; i < headings.length; i += 1) {
      if (headings[i].level - headings[i - 1].level > 1) {
        findings.push({
          severity: 'warning',
          code: 'heading_hierarchy_skip',
          file: relFile,
          message: `Heading level jumped from H${headings[i - 1].level} to H${headings[i].level} ("${headings[i].text}").`,
          action: 'Use sequential heading levels (H1 -> H2 -> H3) for accessibility and parsers.',
        });
        break;
      }
    }

    for (const broken of brokenLocalLinks) {
      findings.push({
        severity: 'error',
        code: 'broken_local_link',
        file: relFile,
        message: `Local link "${broken}" does not resolve to a known page or static file.`,
        action: 'Update the href to a valid route or create the missing target page.',
      });
    }

    pages.push({
      file: relFile,
      route,
      title,
      titleLength: title?.length ?? 0,
      metaDescription,
      metaDescriptionLength: metaDescription?.length ?? 0,
      canonical,
      h1s,
      headings,
      internalLinks,
      brokenLocalLinks,
      jsonLdTypes,
      noindex,
    });
  }

  if (crossOriginCanonicalFiles.length > 0) {
    // One aggregated finding: a wrong siteUrl would otherwise repeat this on every page
    findings.push({
      severity: 'warning',
      code: 'canonical_origin_mismatch',
      file: crossOriginCanonicalFiles[0],
      message: `${crossOriginCanonicalFiles.length} page(s) declare a canonical URL on a different origin than siteUrl (${siteOrigin}).`,
      action:
        'Point canonicals at your own origin or correct siteUrl in wis.config.json; these pages are left out of sitemap.xml and llms.txt.',
    });
  }

  if (pages.length === 0) {
    findings.push({
      severity: 'warning',
      code: 'no_pages_discovered',
      file: '.',
      message: `No HTML/JSX/TSX/MDX/Astro pages found under ${config.contentDirs.join(', ')}.`,
      action: 'Update contentDirs in wis.config.json to point at your page source folder.',
    });
  }

  const errorCount = findings.filter((f) => f.severity === 'error').length;
  const warningCount = findings.filter((f) => f.severity === 'warning').length;
  const rawScore = Math.max(0, 100 - errorCount * 12 - warningCount * 4);
  const score = pages.length === 0 ? Math.min(rawScore, 40) : rawScore;

  const recommendations = Array.from(new Set(findings.map((f) => f.action))).slice(0, 8);

  return {
    siteName: config.siteName,
    siteUrl: config.siteUrl,
    scannedAt: new Date().toISOString(),
    score,
    pagesScanned: pages.length,
    hasSitemap,
    hasRobotsTxt,
    pages,
    findings,
    recommendations,
  };
}
