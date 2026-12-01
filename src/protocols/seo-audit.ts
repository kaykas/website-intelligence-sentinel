import fs from 'node:fs';
import path from 'node:path';
import type { WisConfig } from '../config.js';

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

const PAGE_EXTENSIONS = new Set(['.html', '.htm', '.jsx', '.tsx', '.mdx', '.md']);

function shouldIgnore(name: string, ignorePaths: string[]): boolean {
  return ignorePaths.includes(name) || name.startsWith('.');
}

function walkFiles(dir: string, ignorePaths: string[], out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (shouldIgnore(entry.name, ignorePaths)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, ignorePaths, out);
    } else if (entry.isFile() && PAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

export function discoverSitePageFiles(rootDir: string, config: WisConfig): string[] {
  const ignore = config.qualityGates.ignorePaths;
  const seen = new Set<string>();
  const collected: string[] = [];

  for (const dirRel of config.contentDirs) {
    const abs = path.join(rootDir, dirRel);
    for (const file of walkFiles(abs, ignore)) {
      if (!seen.has(file)) {
        seen.add(file);
        collected.push(file);
      }
    }
  }

  // Fallback: check top-level HTML files if no contentDirs yielded pages
  if (collected.length === 0 && fs.existsSync(rootDir)) {
    for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
      if (entry.isFile() && ['.html', '.htm'].includes(path.extname(entry.name).toLowerCase())) {
        const full = path.join(rootDir, entry.name);
        if (!seen.has(full)) {
          seen.add(full);
          collected.push(full);
        }
      }
    }
  }

  return collected.sort();
}

export function inferRouteFromFile(filePath: string, rootDir: string, config: WisConfig): string {
  const rel = path.relative(rootDir, filePath).split(path.sep).join('/');
  let stripped = rel;
  for (const dir of config.contentDirs) {
    const prefix = `${dir.replace(/^\/+|\/+$/g, '')}/`;
    if (stripped.startsWith(prefix)) {
      stripped = stripped.slice(prefix.length);
      break;
    }
  }

  stripped = stripped.replace(/\.(html|htm|tsx|jsx|mdx|md)$/i, '');
  stripped = stripped.replace(/(^|\/)(index|page)$/i, '$1');
  stripped = stripped.replace(/\/+$/, '');
  return stripped ? `/${stripped}` : '/';
}

function stripTags(raw: string): string {
  return raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseFrontmatter(text: string): Record<string, string> {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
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
  const htmlMatch = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (htmlMatch) return stripTags(htmlMatch[1]);
  if (frontmatter.title) return frontmatter.title;
  const metaObjMatch = text.match(/\btitle\s*:\s*["'`]([^"'`\n]{3,120})["'`]/);
  if (metaObjMatch) return metaObjMatch[1].trim();
  return null;
}

function extractMetaDescription(text: string, frontmatter: Record<string, string>): string | null {
  const metaTag1 = text.match(
    /<meta\b[^>]*\bname\s*=\s*["']description["'][^>]*\bcontent\s*=\s*["']([^"']*)["'][^>]*>/i
  );
  if (metaTag1) return metaTag1[1].trim();
  const metaTag2 = text.match(
    /<meta\b[^>]*\bcontent\s*=\s*["']([^"']*)["'][^>]*\bname\s*=\s*["']description["'][^>]*>/i
  );
  if (metaTag2) return metaTag2[1].trim();
  if (frontmatter.description) return frontmatter.description;
  const metaObjMatch = text.match(/\bdescription\s*:\s*["'`]([^"'`\n]{10,260})["'`]/);
  if (metaObjMatch) return metaObjMatch[1].trim();
  return null;
}

function extractCanonical(text: string, frontmatter: Record<string, string>): string | null {
  const link1 = text.match(
    /<link\b[^>]*\brel\s*=\s*["']canonical["'][^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>/i
  );
  if (link1) return link1[1].trim();
  const link2 = text.match(
    /<link\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*\brel\s*=\s*["']canonical["'][^>]*>/i
  );
  if (link2) return link2[1].trim();
  if (frontmatter.canonical) return frontmatter.canonical;
  const altCanonical = text.match(/\bcanonical\s*:\s*["'`]([^"'`\n]+)["'`]/);
  if (altCanonical) return altCanonical[1].trim();
  return null;
}

function extractHeadings(text: string, ext: string): Array<{ level: number; text: string }> {
  const headings: Array<{ level: number; text: string }> = [];
  const htmlRe = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = htmlRe.exec(text)) !== null) {
    const clean = stripTags(match[2]);
    if (clean) headings.push({ level: Number(match[1]), text: clean });
  }

  if (ext === '.md' || ext === '.mdx') {
    const withoutFrontmatter = text.replace(/^---\r?\n[\s\S]*?\r?\n---/, '');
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
  const re = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim()) as Record<string, unknown> | Array<Record<string, unknown>>;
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

function extractInternalLinks(text: string): string[] {
  const links: string[] = [];
  const hrefRe = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = hrefRe.exec(text)) !== null) {
    const href = match[1].trim();
    if (
      !href ||
      href.startsWith('#') ||
      href.startsWith('http://') ||
      href.startsWith('https://') ||
      href.startsWith('mailto:') ||
      href.startsWith('tel:') ||
      href.startsWith('javascript:')
    ) {
      continue;
    }
    links.push(href);
  }
  return links;
}

function resolveLocalLinkExists(
  href: string,
  sourceFile: string,
  rootDir: string,
  publicDirAbs: string,
  knownRoutes: Set<string>
): boolean {
  const cleanHref = href.split('#')[0].split('?')[0];
  if (!cleanHref || cleanHref === '/') return knownRoutes.has('/') || true;

  if (cleanHref.startsWith('/')) {
    const normalizedRoute = cleanHref.replace(/\.html$/i, '').replace(/\/+$/, '') || '/';
    if (knownRoutes.has(normalizedRoute) || knownRoutes.has(cleanHref)) {
      return true;
    }
    const pubCandidate = path.join(publicDirAbs, cleanHref.slice(1));
    if (fs.existsSync(pubCandidate)) return true;
    const rootCandidate = path.join(rootDir, cleanHref.slice(1));
    if (fs.existsSync(rootCandidate)) return true;
    return false;
  }

  const relativeCandidate = path.resolve(path.dirname(sourceFile), cleanHref);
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
    const frontmatter = parseFrontmatter(text);
    const route = fileRoutes.get(file) ?? '/';

    const title = extractTitle(text, frontmatter);
    const metaDescription = extractMetaDescription(text, frontmatter);
    const canonical = extractCanonical(text, frontmatter);
    const headings = extractHeadings(text, ext);
    const h1s = headings.filter((h) => h.level === 1).map((h) => h.text);
    const internalLinks = extractInternalLinks(text);
    const jsonLdTypes = extractJsonLdTypes(text);

    const brokenLocalLinks = internalLinks.filter(
      (href) => !resolveLocalLinkExists(href, file, resolvedRoot, publicDirAbs, knownRoutes)
    );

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
    });
  }

  if (pages.length === 0) {
    findings.push({
      severity: 'warning',
      code: 'no_pages_discovered',
      file: '.',
      message: `No HTML/JSX/TSX/MDX pages found under ${config.contentDirs.join(', ')}.`,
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
