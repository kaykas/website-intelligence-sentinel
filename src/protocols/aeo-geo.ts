import fs from 'node:fs';
import path from 'node:path';
import type { WisConfig } from '../config.js';
import { assertSafeWriteTarget, isPathInsideRoot, writeTextFileSafe } from '../safe-fs.js';
import {
  isConcreteRoute,
  isErrorPageRoute,
  runSeoAudit,
  type PageSeoInventory,
} from './seo-audit.js';

export interface AeoFinding {
  severity: 'error' | 'warning' | 'info';
  code: string;
  file: string;
  message: string;
  action: string;
}

export interface RobotsPolicyAudit {
  present: boolean;
  blockedTrainCrawlers: string[];
  missingTrainBlocks: string[];
  allowedCiteCrawlers: string[];
  missingCiteAllows: string[];
  /** Citation/search crawlers that the file shuts out of the whole site (own group or `*` fallback). */
  blockedCiteCrawlers: string[];
  hasSitemapDirective: boolean;
}

export interface AeoAuditReport {
  siteName: string;
  siteUrl: string;
  auditedAt: string;
  score: number;
  hasLlmsTxt: boolean;
  hasLlmsFullTxt: boolean;
  hasAiInstructions: boolean;
  jsonLdPagesCount: number;
  jsonLdTypes: string[];
  robotsPolicy: RobotsPolicyAudit;
  findings: AeoFinding[];
}

export interface AeoInitResult {
  written: string[];
  skipped: string[];
  dryRun: boolean;
  previews: Record<string, string>;
}

interface RobotsGroupRules {
  allow: string[];
  disallow: string[];
}

/**
 * Groups rules per RFC 9309: consecutive User-agent lines share the rules that
 * follow them, a User-agent line after a rule starts a new group, and blank
 * lines carry no meaning.
 */
function parseRobotsRules(content: string): Map<string, RobotsGroupRules> {
  const map = new Map<string, RobotsGroupRules>();
  let activeAgents: string[] = [];
  let lastWasUserAgent = false;

  for (const rawLine of content.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const directive = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();

    if (directive === 'user-agent') {
      if (!lastWasUserAgent) activeAgents = [];
      const agent = value.toLowerCase();
      activeAgents.push(agent);
      if (!map.has(agent)) {
        map.set(agent, { allow: [], disallow: [] });
      }
      lastWasUserAgent = true;
    } else if (directive === 'disallow' || directive === 'allow') {
      for (const agent of activeAgents) {
        map.get(agent)?.[directive].push(value);
      }
      lastWasUserAgent = false;
    }
  }
  return map;
}

const isRootPattern = (value: string): boolean => value === '/' || value === '/*';

// A whole-site block: Disallow: / with no equally specific Allow: / (Allow wins ties per RFC 9309)
function isFullyBlocked(entry: RobotsGroupRules | undefined): boolean {
  return Boolean(entry && entry.disallow.some(isRootPattern) && !entry.allow.some(isRootPattern));
}

export function auditAeoSubstrate(
  rootDir: string,
  config: WisConfig,
  precomputedPages?: PageSeoInventory[]
): AeoAuditReport {
  const resolvedRoot = path.resolve(rootDir);
  const publicDirAbs = path.join(resolvedRoot, config.publicDir);
  const pages = precomputedPages ?? runSeoAudit(resolvedRoot, config).pages;

  const llmsPath = fs.existsSync(path.join(publicDirAbs, 'llms.txt'))
    ? path.join(publicDirAbs, 'llms.txt')
    : path.join(resolvedRoot, 'llms.txt');
  const llmsFullPath = fs.existsSync(path.join(publicDirAbs, 'llms-full.txt'))
    ? path.join(publicDirAbs, 'llms-full.txt')
    : path.join(resolvedRoot, 'llms-full.txt');
  const robotsPath = fs.existsSync(path.join(publicDirAbs, 'robots.txt'))
    ? path.join(publicDirAbs, 'robots.txt')
    : path.join(resolvedRoot, 'robots.txt');

  const hasLlmsTxt = fs.existsSync(llmsPath);
  const hasLlmsFullTxt = fs.existsSync(llmsFullPath);
  const hasAiInstructions =
    fs.existsSync(path.join(publicDirAbs, 'ai-instructions.txt')) ||
    fs.existsSync(path.join(publicDirAbs, 'ai-instructions.html')) ||
    fs.existsSync(path.join(publicDirAbs, 'ai-instructions', 'index.html')) ||
    pages.some((p) => p.route === '/ai-instructions');

  const findings: AeoFinding[] = [];

  if (!hasLlmsTxt) {
    findings.push({
      severity: 'error',
      code: 'missing_llms_txt',
      file: path.join(config.publicDir, 'llms.txt'),
      message: 'Missing llms.txt index for AI answer engines and retrieval agents.',
      action: 'Run `wis aeo-init` to generate public/llms.txt.',
    });
  } else {
    const llmsContent = fs.readFileSync(llmsPath, 'utf8');
    if (!/^#\s+\S/m.test(llmsContent)) {
      findings.push({
        severity: 'warning',
        code: 'llms_txt_missing_h1',
        file: path.relative(resolvedRoot, llmsPath),
        message: 'llms.txt does not start with a Markdown H1 title.',
        action: 'Add a top-level `# Site Name` heading at the start of llms.txt.',
      });
    }
    if (!/^>\s+\S/m.test(llmsContent)) {
      findings.push({
        severity: 'warning',
        code: 'llms_txt_missing_summary',
        file: path.relative(resolvedRoot, llmsPath),
        message: 'llms.txt is missing a blockquote summary (`> ...`).',
        action: 'Add a concise blockquote summary right below the H1 in llms.txt.',
      });
    }
  }

  if (!hasLlmsFullTxt) {
    findings.push({
      severity: 'warning',
      code: 'missing_llms_full_txt',
      file: path.join(config.publicDir, 'llms-full.txt'),
      message: 'Missing llms-full.txt full-text knowledge index.',
      action: 'Run `wis aeo-init` to generate public/llms-full.txt from local pages.',
    });
  }

  const robotsPresent = fs.existsSync(robotsPath);
  const blockedTrainCrawlers: string[] = [];
  const missingTrainBlocks: string[] = [];
  const allowedCiteCrawlers: string[] = [];
  const missingCiteAllows: string[] = [];
  const blockedCiteCrawlers: string[] = [];
  let hasSitemapDirective = false;

  if (robotsPresent) {
    const robotsContent = fs.readFileSync(robotsPath, 'utf8');
    hasSitemapDirective = /^sitemap\s*:/im.test(robotsContent);
    const rules = parseRobotsRules(robotsContent);

    // A crawler obeys its own group when one exists and falls back to `*` otherwise
    const wildcard = rules.get('*');
    const effectiveRules = (bot: string): RobotsGroupRules | undefined =>
      rules.get(bot.toLowerCase()) ?? wildcard;

    for (const bot of config.aeo.trainCrawlers) {
      if (isFullyBlocked(effectiveRules(bot))) {
        blockedTrainCrawlers.push(bot);
      } else {
        missingTrainBlocks.push(bot);
      }
    }

    for (const bot of config.aeo.citeCrawlers) {
      const own = rules.get(bot.toLowerCase());
      if (isFullyBlocked(effectiveRules(bot))) {
        blockedCiteCrawlers.push(bot);
      } else if (own && own.allow.some(isRootPattern)) {
        allowedCiteCrawlers.push(bot);
      } else {
        missingCiteAllows.push(bot);
      }
    }

    if (blockedCiteCrawlers.length > 0) {
      findings.push({
        severity: 'error',
        code: 'robots_cite_crawlers_blocked',
        file: path.relative(resolvedRoot, robotsPath),
        message: `AI citation/search crawlers are blocked from the whole site: ${blockedCiteCrawlers.join(', ')}.`,
        action:
          'Remove the Disallow: / rule that applies to these crawlers (their own group or the * group) so answer engines can cite the site.',
      });
    }

    if (missingTrainBlocks.length > 0) {
      findings.push({
        severity: 'warning',
        code: 'robots_train_crawlers_open',
        file: path.relative(resolvedRoot, robotsPath),
        message: `AI training crawlers not blocked: ${missingTrainBlocks.join(', ')}.`,
        action: 'Add explicit Disallow: / blocks for AI training crawlers while allowing citation bots.',
      });
    }
    if (missingCiteAllows.length > 0) {
      findings.push({
        severity: 'warning',
        code: 'robots_cite_crawlers_unlisted',
        file: path.relative(resolvedRoot, robotsPath),
        message: `AI citation/search crawlers not explicitly allowed: ${missingCiteAllows.join(', ')}.`,
        action: 'Add explicit Allow: / directives for AI citation and search bots in robots.txt.',
      });
    }
    if (!hasSitemapDirective) {
      findings.push({
        severity: 'info',
        code: 'robots_missing_sitemap',
        file: path.relative(resolvedRoot, robotsPath),
        message: 'robots.txt does not declare a Sitemap: directive.',
        action: `Add \`Sitemap: ${config.siteUrl}/sitemap.xml\` to robots.txt.`,
      });
    }
  } else {
    missingTrainBlocks.push(...config.aeo.trainCrawlers);
    missingCiteAllows.push(...config.aeo.citeCrawlers);
    findings.push({
      severity: 'error',
      code: 'missing_robots_txt',
      file: path.join(config.publicDir, 'robots.txt'),
      message: 'Missing robots.txt for train-vs-cite crawler policy.',
      action: 'Run `wis aeo-init` to generate public/robots.txt.',
    });
  }

  const jsonLdPages = pages.filter((p) => p.jsonLdTypes.length > 0);
  const jsonLdTypes = Array.from(new Set(jsonLdPages.flatMap((p) => p.jsonLdTypes)));
  if (jsonLdPages.length === 0) {
    findings.push({
      severity: 'warning',
      code: 'missing_json_ld',
      file: config.contentDirs[0] ?? '.',
      message: 'No JSON-LD structured data detected across scanned site pages.',
      action: 'Add Organization, WebSite, or FAQPage JSON-LD script blocks to key pages.',
    });
  }

  if (!hasAiInstructions) {
    findings.push({
      severity: 'info',
      code: 'missing_ai_instructions',
      file: path.join(config.publicDir, 'ai-instructions.txt'),
      message: 'Optional /ai-instructions endpoint not present.',
      action: 'Consider adding public/ai-instructions.txt with concise citation guidelines.',
    });
  }

  const errorCount = findings.filter((f) => f.severity === 'error').length;
  const warningCount = findings.filter((f) => f.severity === 'warning').length;
  const infoCount = findings.filter((f) => f.severity === 'info').length;
  const score = Math.max(0, 100 - errorCount * 22 - warningCount * 10 - infoCount * 3);

  return {
    siteName: config.siteName,
    siteUrl: config.siteUrl,
    auditedAt: new Date().toISOString(),
    score,
    hasLlmsTxt,
    hasLlmsFullTxt,
    hasAiInstructions,
    jsonLdPagesCount: jsonLdPages.length,
    jsonLdTypes,
    robotsPolicy: {
      present: robotsPresent,
      blockedTrainCrawlers,
      missingTrainBlocks,
      allowedCiteCrawlers,
      missingCiteAllows,
      blockedCiteCrawlers,
      hasSitemapDirective,
    },
    findings,
  };
}

export type PageExclusionReason =
  | 'dynamic-route'
  | 'error-page'
  | 'noindex'
  | 'cross-origin-canonical'
  | 'invalid-url';

export interface IndexablePageEntry {
  url: string;
  page: PageSeoInventory;
}

export interface IndexablePageSelection {
  entries: IndexablePageEntry[];
  excluded: Array<{ route: string; file: string; reason: PageExclusionReason }>;
}

function siteBase(config: WisConfig): string {
  return config.siteUrl.trim().replace(/\/+$/, '');
}

// Percent-encodes spaces and non-ASCII characters; returns null for unparseable input
function toAbsoluteUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function routeToUrl(base: string, route: string): string | null {
  const clean = route.startsWith('/') ? route : `/${route}`;
  return toAbsoluteUrl(`${base}${clean === '/' ? '/' : clean.replace(/\/+$/, '')}`);
}

/**
 * Picks the pages that belong in sitemap.xml and llms.txt and resolves one
 * absolute URL for each. Dynamic route templates, error pages, noindex pages,
 * and pages whose canonical points at another origin are left out with a reason.
 */
export function selectIndexablePages(
  config: WisConfig,
  pages: PageSeoInventory[]
): IndexablePageSelection {
  const base = siteBase(config);
  let siteOrigin: string | null = null;
  try {
    siteOrigin = new URL(base).origin;
  } catch {
    siteOrigin = null;
  }

  const entries: IndexablePageEntry[] = [];
  const excluded: IndexablePageSelection['excluded'] = [];
  const seen = new Set<string>();

  for (const page of pages) {
    const skip = (reason: PageExclusionReason): void => {
      excluded.push({ route: page.route, file: page.file, reason });
    };
    if (!isConcreteRoute(page.route)) {
      skip('dynamic-route');
      continue;
    }
    if (isErrorPageRoute(page.route)) {
      skip('error-page');
      continue;
    }
    if (page.noindex) {
      skip('noindex');
      continue;
    }

    let url: string | null = null;
    const canonical = page.canonical?.trim();
    if (canonical && /^https?:\/\//i.test(canonical)) {
      url = toAbsoluteUrl(canonical);
      if (url && siteOrigin && new URL(url).origin !== siteOrigin) {
        skip('cross-origin-canonical');
        continue;
      }
    }
    url = url ?? routeToUrl(base, page.route);
    if (!url) {
      skip('invalid-url');
      continue;
    }
    if (seen.has(url)) continue;
    seen.add(url);
    entries.push({ url, page });
  }

  return { entries, excluded };
}

// Collapses whitespace so a value can never break out of its Markdown line
function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function markdownLinkLabel(value: string): string {
  return singleLine(value).replace(/[[\]]/g, (ch) => `\\${ch}`);
}

export function generateLlmsTxt(config: WisConfig, pages: PageSeoInventory[]): string {
  const base = siteBase(config);
  const lines: string[] = [
    `# ${singleLine(config.siteName)}`,
    '',
    `> ${singleLine(config.description)}`,
    '',
    '## Key Pages',
    '',
  ];

  const addedUrls = new Set<string>();
  for (const link of config.aeo.coreLinks) {
    const linkUrl = singleLine(link.url);
    lines.push(`- [${markdownLinkLabel(link.title)}](${linkUrl}): ${singleLine(link.description)}`);
    addedUrls.add(toAbsoluteUrl(linkUrl) ?? linkUrl);
  }

  for (const { url, page } of selectIndexablePages(config, pages).entries) {
    if (addedUrls.has(url)) continue;
    const title = page.title || page.h1s[0] || page.route;
    const desc = page.metaDescription || `Page at ${page.route}.`;
    lines.push(`- [${markdownLinkLabel(title)}](${url}): ${singleLine(desc)}`);
    addedUrls.add(url);
  }

  lines.push('');
  lines.push('## Full Index');
  lines.push('');
  lines.push(
    `- [Full Site Knowledge Index](${base}/llms-full.txt): Complete page titles, summaries, and section outline.`
  );
  lines.push('');
  return lines.join('\n');
}

export function generateLlmsFullTxt(config: WisConfig, pages: PageSeoInventory[]): string {
  const lines: string[] = [
    `# ${singleLine(config.siteName)} (Full Index)`,
    '',
    `> ${singleLine(config.description)}`,
    '',
    `Canonical origin: ${siteBase(config)}`,
    '',
  ];

  for (const { url, page } of selectIndexablePages(config, pages).entries) {
    lines.push(`## ${singleLine(page.title || page.h1s[0] || page.route)}`);
    lines.push(`URL: ${url}`);
    if (page.metaDescription) {
      lines.push(`Summary: ${singleLine(page.metaDescription)}`);
    }
    if (page.headings.length > 0) {
      lines.push('Sections:');
      for (const h of page.headings) {
        lines.push(`- H${h.level}: ${singleLine(h.text)}`);
      }
    }
    if (page.jsonLdTypes.length > 0) {
      lines.push(`Structured Data: ${page.jsonLdTypes.join(', ')}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function generateTrainVsCiteRobotsTxt(config: WisConfig): string {
  const lines: string[] = [
    '# AEO Robots.txt Policy: Block AI Training, Allow AI Citation and Search',
    'User-agent: *',
    'Allow: /',
    '',
    '# Block AI model training crawlers',
  ];

  for (const bot of config.aeo.trainCrawlers) {
    lines.push(`User-agent: ${bot}`);
    lines.push('Disallow: /');
    lines.push('');
  }

  lines.push('# Allow AI citation engines and search crawlers');
  for (const bot of config.aeo.citeCrawlers) {
    lines.push(`User-agent: ${bot}`);
    lines.push('Allow: /');
    lines.push('');
  }

  lines.push(`Sitemap: ${config.siteUrl}/sitemap.xml`);
  lines.push('');
  return lines.join('\n');
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Sorted, de-duplicated absolute URLs for sitemap.xml (site root first, then code-unit order). */
export function collectSitemapUrls(config: WisConfig, pages: PageSeoInventory[]): string[] {
  const base = siteBase(config);
  const urls = new Set<string>();

  for (const route of config.routes) {
    if (!isConcreteRoute(route) || isErrorPageRoute(route)) continue;
    const url = routeToUrl(base, route);
    if (url) urls.add(url);
  }
  for (const { url } of selectIndexablePages(config, pages).entries) {
    urls.add(url);
  }

  const rootUrl = toAbsoluteUrl(`${base}/`) ?? `${base}/`;
  return Array.from(urls).sort((a, b) => {
    if (a === rootUrl) return b === rootUrl ? 0 : -1;
    if (b === rootUrl) return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

export function generateSitemapXml(config: WisConfig, pages: PageSeoInventory[]): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ];
  for (const loc of collectSitemapUrls(config, pages)) {
    lines.push('  <url>');
    lines.push(`    <loc>${escapeXml(loc)}</loc>`);
    lines.push('  </url>');
  }
  lines.push('</urlset>');
  lines.push('');
  return lines.join('\n');
}

export interface WriteSitemapResult {
  path: string;
  written: boolean;
  dryRun: boolean;
  urlCount: number;
  xml: string;
  /** Discovered pages left out of the sitemap, with the reason for each. */
  excluded: IndexablePageSelection['excluded'];
}

export function writeSitemapXml(
  rootDir: string,
  config: WisConfig,
  options: { publicDirOverride?: string; force?: boolean; dryRun?: boolean } = {}
): WriteSitemapResult {
  const resolvedRoot = path.resolve(rootDir);
  const targetPublicRel = options.publicDirOverride ?? config.publicDir;
  if (!isPathInsideRoot(resolvedRoot, targetPublicRel)) {
    throw new Error('publicDir must resolve inside the project root directory.');
  }
  const publicDir = path.resolve(resolvedRoot, targetPublicRel);
  const seo = runSeoAudit(resolvedRoot, config);
  const xml = generateSitemapXml(config, seo.pages);
  const urlCount = collectSitemapUrls(config, seo.pages).length;
  const { excluded } = selectIndexablePages(config, seo.pages);

  const dest = path.join(publicDir, 'sitemap.xml');
  const rel = path.relative(resolvedRoot, dest);
  const dryRun = Boolean(options.dryRun);

  if (fs.existsSync(dest) && !options.force) {
    return { path: rel, written: false, dryRun, urlCount, xml, excluded };
  }

  // Fails before any write when the target resolves outside the project root
  const writeOptions = { rootDir: resolvedRoot, followSymlinksInsideRoot: true };
  assertSafeWriteTarget(dest, writeOptions);
  if (!dryRun) {
    writeTextFileSafe(dest, xml, writeOptions);
  }

  return { path: rel, written: true, dryRun, urlCount, xml, excluded };
}

export function initAeoSubstrate(
  rootDir: string,
  config: WisConfig,
  options: {
    publicDirOverride?: string;
    force?: boolean;
    dryRun?: boolean;
    includeSitemap?: boolean;
  } = {}
): AeoInitResult {
  const resolvedRoot = path.resolve(rootDir);
  const targetPublicRel = options.publicDirOverride ?? config.publicDir;
  if (!isPathInsideRoot(resolvedRoot, targetPublicRel)) {
    throw new Error('publicDir must resolve inside the project root directory.');
  }
  const publicDir = path.resolve(resolvedRoot, targetPublicRel);
  const seo = runSeoAudit(resolvedRoot, config);

  const artifacts: Record<string, string> = {
    'llms.txt': generateLlmsTxt(config, seo.pages),
    'llms-full.txt': generateLlmsFullTxt(config, seo.pages),
    'robots.txt': generateTrainVsCiteRobotsTxt(config),
  };
  if (options.includeSitemap) {
    artifacts['sitemap.xml'] = generateSitemapXml(config, seo.pages);
  }

  const written: string[] = [];
  const skipped: string[] = [];
  const pending: Array<{ dest: string; rel: string; content: string }> = [];
  // In-project symlinks are followed; links that leave the project root are refused
  const writeOptions = { rootDir: resolvedRoot, followSymlinksInsideRoot: true };

  for (const [filename, content] of Object.entries(artifacts)) {
    const dest = path.join(publicDir, filename);
    const rel = path.relative(resolvedRoot, dest);
    if (fs.existsSync(dest) && !options.force) {
      skipped.push(rel);
      continue;
    }
    // Validate every target first so an escaping path aborts before any file is written
    assertSafeWriteTarget(dest, writeOptions);
    pending.push({ dest, rel, content });
  }

  for (const item of pending) {
    if (!options.dryRun) {
      writeTextFileSafe(item.dest, item.content, writeOptions);
    }
    written.push(item.rel);
  }

  return {
    written,
    skipped,
    dryRun: Boolean(options.dryRun),
    previews: artifacts,
  };
}
