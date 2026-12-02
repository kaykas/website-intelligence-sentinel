import fs from 'node:fs';
import path from 'node:path';
import type { WisConfig } from '../config.js';
import { isPathInsideRoot } from '../config.js';
import { runSeoAudit, type PageSeoInventory } from './seo-audit.js';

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

function parseRobotsRules(content: string): Map<string, { allow: string[]; disallow: string[] }> {
  const map = new Map<string, { allow: string[]; disallow: string[] }>();
  let activeAgents: string[] = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) {
      activeAgents = [];
      continue;
    }
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const directive = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();

    if (directive === 'user-agent') {
      const agent = value.toLowerCase();
      activeAgents.push(agent);
      if (!map.has(agent)) {
        map.set(agent, { allow: [], disallow: [] });
      }
    } else if (directive === 'disallow') {
      for (const agent of activeAgents) {
        map.get(agent)?.disallow.push(value);
      }
    } else if (directive === 'allow') {
      for (const agent of activeAgents) {
        map.get(agent)?.allow.push(value);
      }
    }
  }
  return map;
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
  let hasSitemapDirective = false;

  if (robotsPresent) {
    const robotsContent = fs.readFileSync(robotsPath, 'utf8');
    hasSitemapDirective = /^sitemap\s*:/im.test(robotsContent);
    const rules = parseRobotsRules(robotsContent);

    for (const bot of config.aeo.trainCrawlers) {
      const entry = rules.get(bot.toLowerCase());
      if (entry && entry.disallow.includes('/')) {
        blockedTrainCrawlers.push(bot);
      } else {
        missingTrainBlocks.push(bot);
      }
    }

    for (const bot of config.aeo.citeCrawlers) {
      const entry = rules.get(bot.toLowerCase());
      if (entry && entry.allow.includes('/')) {
        allowedCiteCrawlers.push(bot);
      } else {
        missingCiteAllows.push(bot);
      }
    }

    if (missingTrainBlocks.length > 0) {
      findings.push({
        severity: 'warning',
        code: 'robots_train_crawlers_open',
        file: path.relative(resolvedRoot, robotsPath),
        message: `AI training crawlers not explicitly blocked: ${missingTrainBlocks.join(', ')}.`,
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
      hasSitemapDirective,
    },
    findings,
  };
}

export function generateLlmsTxt(config: WisConfig, pages: PageSeoInventory[]): string {
  const lines: string[] = [
    `# ${config.siteName}`,
    '',
    `> ${config.description}`,
    '',
    '## Key Pages',
    '',
  ];

  const addedUrls = new Set<string>();
  for (const link of config.aeo.coreLinks) {
    lines.push(`- [${link.title}](${link.url}): ${link.description}`);
    addedUrls.add(link.url);
  }

  for (const page of pages) {
    const url = `${config.siteUrl}${page.route === '/' ? '/' : page.route}`;
    if (addedUrls.has(url)) continue;
    const title = page.title || page.h1s[0] || page.route;
    const desc = page.metaDescription || `Page at ${page.route}.`;
    lines.push(`- [${title}](${url}): ${desc}`);
    addedUrls.add(url);
  }

  lines.push('');
  lines.push('## Full Index');
  lines.push('');
  lines.push(
    `- [Full Site Knowledge Index](${config.siteUrl}/llms-full.txt): Complete page titles, summaries, and section outline.`
  );
  lines.push('');
  return lines.join('\n');
}

export function generateLlmsFullTxt(config: WisConfig, pages: PageSeoInventory[]): string {
  const lines: string[] = [
    `# ${config.siteName} (Full Index)`,
    '',
    `> ${config.description}`,
    '',
    `Canonical origin: ${config.siteUrl}`,
    '',
  ];

  for (const page of pages) {
    const url = `${config.siteUrl}${page.route === '/' ? '/' : page.route}`;
    lines.push(`## ${page.title || page.h1s[0] || page.route}`);
    lines.push(`URL: ${url}`);
    if (page.metaDescription) {
      lines.push(`Summary: ${page.metaDescription}`);
    }
    if (page.headings.length > 0) {
      lines.push('Sections:');
      for (const h of page.headings) {
        lines.push(`- H${h.level}: ${h.text}`);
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

export function generateSitemapXml(config: WisConfig, pages: PageSeoInventory[]): string {
  const base = config.siteUrl.replace(/\/+$/, '');
  const urls = new Set<string>();

  for (const route of config.routes) {
    const clean = route.startsWith('/') ? route : `/${route}`;
    urls.add(`${base}${clean === '/' ? '/' : clean.replace(/\/+$/, '')}`);
  }

  for (const page of pages) {
    if (page.canonical && /^https?:\/\//i.test(page.canonical.trim())) {
      urls.add(page.canonical.trim());
    } else {
      const clean = page.route.startsWith('/') ? page.route : `/${page.route}`;
      urls.add(`${base}${clean === '/' ? '/' : clean.replace(/\/+$/, '')}`);
    }
  }

  const sortedUrls = Array.from(urls).sort((a, b) => {
    const rootUrl = `${base}/`;
    if (a === rootUrl) return -1;
    if (b === rootUrl) return 1;
    return a.localeCompare(b);
  });

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ];
  for (const loc of sortedUrls) {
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
  const urlCount = (xml.match(/<loc>/g) ?? []).length;

  const dest = path.join(publicDir, 'sitemap.xml');
  const rel = path.relative(resolvedRoot, dest);

  if (fs.existsSync(dest) && !options.force) {
    return { path: rel, written: false, dryRun: Boolean(options.dryRun), urlCount, xml };
  }

  if (!options.dryRun) {
    fs.mkdirSync(publicDir, { recursive: true });
    fs.writeFileSync(dest, xml, 'utf8');
  }

  return { path: rel, written: true, dryRun: Boolean(options.dryRun), urlCount, xml };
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

  if (!options.dryRun) {
    fs.mkdirSync(publicDir, { recursive: true });
  }

  for (const [filename, content] of Object.entries(artifacts)) {
    const dest = path.join(publicDir, filename);
    const rel = path.relative(resolvedRoot, dest);
    if (fs.existsSync(dest) && !options.force) {
      skipped.push(rel);
      continue;
    }
    if (!options.dryRun) {
      fs.writeFileSync(dest, content, 'utf8');
    }
    written.push(rel);
  }

  return {
    written,
    skipped,
    dryRun: Boolean(options.dryRun),
    previews: artifacts,
  };
}
