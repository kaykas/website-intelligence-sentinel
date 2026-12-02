import fs from 'node:fs';
import path from 'node:path';
import { isPathInsideRoot } from './safe-fs.js';

export type SearchConsoleProvider = 'mock' | 'gsc';
export type AnalyticsProvider = 'mock' | 'ga4' | 'clarity';
export type IndexingProvider = 'mock' | 'bing-indexnow';
export type CrawlerProvider = 'mock' | 'firecrawl';
export type LlmProvider = 'mock' | 'anthropic';

export interface AeoCoreLink {
  title: string;
  url: string;
  description: string;
}

export interface WisConfig {
  schemaVersion: 1;
  siteName: string;
  siteUrl: string;
  description: string;
  contentDirs: string[];
  publicDir: string;
  stateDir: string;
  routes: string[];
  aeo: {
    trainCrawlers: string[];
    citeCrawlers: string[];
    coreLinks: AeoCoreLink[];
  };
  connectors: {
    searchConsole: SearchConsoleProvider;
    analytics: AnalyticsProvider;
    indexing: IndexingProvider;
    crawler: CrawlerProvider;
    llm: LlmProvider;
  };
  qualityGates: {
    copyEnabled: boolean;
    designEnabled: boolean;
    maxUppercaseRules: number;
    ignorePaths: string[];
  };
}

export const DEFAULT_TRAIN_CRAWLERS = [
  'GPTBot',
  'ClaudeBot',
  'CCBot',
  'Bytespider',
  'Amazonbot',
  'Google-Extended',
  'Applebot-Extended',
];

export const DEFAULT_CITE_CRAWLERS = [
  'OAI-SearchBot',
  'ChatGPT-User',
  'Claude-SearchBot',
  'Claude-User',
  'PerplexityBot',
  'Perplexity-User',
  'Bingbot',
  'Googlebot',
  'Applebot',
];

// Dependency folders, VCS metadata, local WIS state, and framework build output
export const DEFAULT_GATE_IGNORE_PATHS = [
  'node_modules',
  'dist',
  '.next',
  '.git',
  '.wis',
  'build',
  '.svelte-kit',
  '.astro',
  '.nuxt',
  '.output',
  '.vercel',
  '.cache',
  'coverage',
];

export interface StarterConfigOptions {
  siteName?: string;
  siteUrl?: string;
  description?: string;
  contentDirs?: string[];
  publicDir?: string;
  routes?: string[];
}

export { isPathInsideRoot } from './safe-fs.js';

function validateContainedConfigPath(
  value: string,
  fieldName: string,
  rootDir?: string
): string | null {
  if (!value.trim()) {
    return `${fieldName} must be a non-empty path inside the project root.`;
  }
  if (!rootDir) {
    if (path.isAbsolute(value)) {
      return `${fieldName} must stay inside the project root (absolute paths are not allowed).`;
    }
    const virtualRoot = path.resolve('/wis-virtual-root');
    const resolved = path.resolve(virtualRoot, value);
    const rel = path.relative(virtualRoot, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return `${fieldName} must stay inside the project root (path traversal is not allowed).`;
    }
    return null;
  }

  if (!isPathInsideRoot(rootDir, value)) {
    return `${fieldName} must resolve inside the project root directory.`;
  }
  return null;
}

export function createStarterConfig(options: StarterConfigOptions = {}): WisConfig {
  const siteName = options.siteName?.trim() || 'Acme Studio';
  const siteUrl = normalizeSiteUrl(options.siteUrl?.trim() || 'https://example.com');
  const description =
    options.description?.trim() ||
    'Independent web design and engineering studio building fast, accessible websites.';

  return {
    schemaVersion: 1,
    siteName,
    siteUrl,
    description,
    contentDirs: options.contentDirs ?? ['src', 'app', 'pages', 'content'],
    publicDir: options.publicDir ?? 'public',
    stateDir: '.wis',
    routes: options.routes ?? ['/'],
    aeo: {
      trainCrawlers: [...DEFAULT_TRAIN_CRAWLERS],
      citeCrawlers: [...DEFAULT_CITE_CRAWLERS],
      coreLinks: [
        {
          title: `${siteName} Home`,
          url: `${siteUrl}/`,
          description: 'Primary overview, core services, and contact links.',
        },
      ],
    },
    connectors: {
      searchConsole: 'mock',
      analytics: 'mock',
      indexing: 'mock',
      crawler: 'mock',
      llm: 'mock',
    },
    qualityGates: {
      copyEnabled: true,
      designEnabled: true,
      maxUppercaseRules: 2,
      ignorePaths: [...DEFAULT_GATE_IGNORE_PATHS],
    },
  };
}

/** Returns an error message when a site URL is unusable, or null when it is a clean http(s) URL. */
export function describeSiteUrlProblem(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^https?:\/\/.+/i.test(trimmed) || /\s/.test(trimmed)) {
    return 'siteUrl must be a valid http(s) URL.';
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return 'siteUrl must be a valid http(s) URL.';
  }
  if (parsed.username || parsed.password) {
    return 'siteUrl must not embed credentials (user:pass@host).';
  }
  if (parsed.search || parsed.hash) {
    return 'siteUrl must not include a query string or fragment.';
  }
  return null;
}

export function normalizeSiteUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

export interface ConfigValidationResult {
  valid: boolean;
  errors: string[];
  config?: WisConfig;
}

const VALID_SC = new Set<SearchConsoleProvider>(['mock', 'gsc']);
const VALID_ANALYTICS = new Set<AnalyticsProvider>(['mock', 'ga4', 'clarity']);
const VALID_INDEXING = new Set<IndexingProvider>(['mock', 'bing-indexnow']);
const VALID_CRAWLER = new Set<CrawlerProvider>(['mock', 'firecrawl']);
const VALID_LLM = new Set<LlmProvider>(['mock', 'anthropic']);

export function validateConfig(raw: unknown, rootDir?: string): ConfigValidationResult {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, errors: ['Config must be a JSON object.'] };
  }

  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    errors.push('schemaVersion must be 1.');
  }
  if (typeof obj.siteName !== 'string' || obj.siteName.trim().length === 0) {
    errors.push('siteName must be a non-empty string.');
  }
  if (typeof obj.siteUrl !== 'string') {
    errors.push('siteUrl must be a valid http(s) URL.');
  } else {
    const siteUrlProblem = describeSiteUrlProblem(obj.siteUrl);
    if (siteUrlProblem) errors.push(siteUrlProblem);
  }
  if (obj.description !== undefined && typeof obj.description !== 'string') {
    errors.push('description must be a string.');
  }
  if (obj.contentDirs !== undefined) {
    if (!Array.isArray(obj.contentDirs) || !obj.contentDirs.every((d) => typeof d === 'string')) {
      errors.push('contentDirs must be an array of directory paths.');
    } else {
      for (let i = 0; i < obj.contentDirs.length; i += 1) {
        const pathErr = validateContainedConfigPath(
          obj.contentDirs[i] as string,
          `contentDirs[${i}]`,
          rootDir
        );
        if (pathErr) errors.push(pathErr);
      }
    }
  }
  if (obj.publicDir !== undefined) {
    if (typeof obj.publicDir !== 'string') {
      errors.push('publicDir must be a string.');
    } else {
      const pathErr = validateContainedConfigPath(obj.publicDir, 'publicDir', rootDir);
      if (pathErr) errors.push(pathErr);
    }
  }
  if (obj.stateDir !== undefined) {
    if (typeof obj.stateDir !== 'string') {
      errors.push('stateDir must be a string.');
    } else {
      const pathErr = validateContainedConfigPath(obj.stateDir, 'stateDir', rootDir);
      if (pathErr) errors.push(pathErr);
    }
  }
  if (
    obj.routes !== undefined &&
    (!Array.isArray(obj.routes) || !obj.routes.every((r) => typeof r === 'string'))
  ) {
    errors.push('routes must be an array of URL path strings.');
  }

  if (obj.aeo !== undefined) {
    if (!obj.aeo || typeof obj.aeo !== 'object' || Array.isArray(obj.aeo)) {
      errors.push('aeo must be an object.');
    } else {
      const aeoRaw = obj.aeo as Record<string, unknown>;
      if (
        aeoRaw.trainCrawlers !== undefined &&
        (!Array.isArray(aeoRaw.trainCrawlers) ||
          !aeoRaw.trainCrawlers.every((c) => typeof c === 'string' && c.trim().length > 0))
      ) {
        errors.push('aeo.trainCrawlers must be an array of non-empty strings.');
      }
      if (
        aeoRaw.citeCrawlers !== undefined &&
        (!Array.isArray(aeoRaw.citeCrawlers) ||
          !aeoRaw.citeCrawlers.every((c) => typeof c === 'string' && c.trim().length > 0))
      ) {
        errors.push('aeo.citeCrawlers must be an array of non-empty strings.');
      }
      if (aeoRaw.coreLinks !== undefined) {
        if (
          !Array.isArray(aeoRaw.coreLinks) ||
          !aeoRaw.coreLinks.every(
            (link) =>
              link &&
              typeof link === 'object' &&
              !Array.isArray(link) &&
              typeof (link as Record<string, unknown>).title === 'string' &&
              typeof (link as Record<string, unknown>).url === 'string' &&
              typeof (link as Record<string, unknown>).description === 'string'
          )
        ) {
          errors.push('aeo.coreLinks must be an array of { title, url, description } objects.');
        }
      }
    }
  }

  if (obj.qualityGates !== undefined) {
    if (
      !obj.qualityGates ||
      typeof obj.qualityGates !== 'object' ||
      Array.isArray(obj.qualityGates)
    ) {
      errors.push('qualityGates must be an object.');
    } else {
      const gatesRaw = obj.qualityGates as Record<string, unknown>;
      if (
        gatesRaw.ignorePaths !== undefined &&
        (!Array.isArray(gatesRaw.ignorePaths) ||
          !gatesRaw.ignorePaths.every((p) => typeof p === 'string'))
      ) {
        errors.push('qualityGates.ignorePaths must be an array of strings.');
      }
    }
  }

  const connectorsObj =
    obj.connectors && typeof obj.connectors === 'object' && !Array.isArray(obj.connectors)
      ? (obj.connectors as Record<string, unknown>)
      : {};

  const searchConsole = (connectorsObj.searchConsole ?? 'mock') as SearchConsoleProvider;
  const analytics = (connectorsObj.analytics ?? 'mock') as AnalyticsProvider;
  const indexing = (connectorsObj.indexing ?? 'mock') as IndexingProvider;
  const crawler = (connectorsObj.crawler ?? 'mock') as CrawlerProvider;
  const llm = (connectorsObj.llm ?? 'mock') as LlmProvider;

  if (!VALID_SC.has(searchConsole)) {
    errors.push(`connectors.searchConsole must be one of: ${[...VALID_SC].join(', ')}.`);
  }
  if (!VALID_ANALYTICS.has(analytics)) {
    errors.push(`connectors.analytics must be one of: ${[...VALID_ANALYTICS].join(', ')}.`);
  }
  if (!VALID_INDEXING.has(indexing)) {
    errors.push(`connectors.indexing must be one of: ${[...VALID_INDEXING].join(', ')}.`);
  }
  if (!VALID_CRAWLER.has(crawler)) {
    errors.push(`connectors.crawler must be one of: ${[...VALID_CRAWLER].join(', ')}.`);
  }
  if (!VALID_LLM.has(llm)) {
    errors.push(`connectors.llm must be one of: ${[...VALID_LLM].join(', ')}.`);
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const starter = createStarterConfig({
    siteName: obj.siteName as string,
    siteUrl: obj.siteUrl as string,
    description: typeof obj.description === 'string' ? obj.description : undefined,
    contentDirs: Array.isArray(obj.contentDirs) ? (obj.contentDirs as string[]) : undefined,
    publicDir: typeof obj.publicDir === 'string' ? obj.publicDir : undefined,
    routes: Array.isArray(obj.routes) ? (obj.routes as string[]) : undefined,
  });

  const aeoObj =
    obj.aeo && typeof obj.aeo === 'object' && !Array.isArray(obj.aeo)
      ? (obj.aeo as Record<string, unknown>)
      : {};

  const gatesObj =
    obj.qualityGates && typeof obj.qualityGates === 'object' && !Array.isArray(obj.qualityGates)
      ? (obj.qualityGates as Record<string, unknown>)
      : {};

  const merged: WisConfig = {
    ...starter,
    stateDir: typeof obj.stateDir === 'string' ? obj.stateDir : starter.stateDir,
    aeo: {
      trainCrawlers: Array.isArray(aeoObj.trainCrawlers)
        ? (aeoObj.trainCrawlers as string[])
        : starter.aeo.trainCrawlers,
      citeCrawlers: Array.isArray(aeoObj.citeCrawlers)
        ? (aeoObj.citeCrawlers as string[])
        : starter.aeo.citeCrawlers,
      coreLinks: Array.isArray(aeoObj.coreLinks)
        ? (aeoObj.coreLinks as AeoCoreLink[])
        : starter.aeo.coreLinks,
    },
    connectors: {
      searchConsole,
      analytics,
      indexing,
      crawler,
      llm,
    },
    qualityGates: {
      copyEnabled:
        typeof gatesObj.copyEnabled === 'boolean'
          ? gatesObj.copyEnabled
          : starter.qualityGates.copyEnabled,
      designEnabled:
        typeof gatesObj.designEnabled === 'boolean'
          ? gatesObj.designEnabled
          : starter.qualityGates.designEnabled,
      maxUppercaseRules:
        typeof gatesObj.maxUppercaseRules === 'number' && Number.isFinite(gatesObj.maxUppercaseRules)
          ? gatesObj.maxUppercaseRules
          : starter.qualityGates.maxUppercaseRules,
      ignorePaths: Array.isArray(gatesObj.ignorePaths)
        ? (gatesObj.ignorePaths as string[])
        : starter.qualityGates.ignorePaths,
    },
  };

  return { valid: true, errors: [], config: merged };
}

export interface LoadedConfig {
  config: WisConfig;
  configPath: string | null;
  rootDir: string;
}

export function loadConfig(rootDir: string, explicitConfigPath?: string): LoadedConfig {
  const resolvedRoot = path.resolve(rootDir);
  if (!fs.existsSync(resolvedRoot)) {
    throw new Error(`Directory does not exist: ${resolvedRoot}`);
  }
  if (!fs.statSync(resolvedRoot).isDirectory()) {
    throw new Error(`Path is not a directory: ${resolvedRoot}`);
  }

  const candidate = explicitConfigPath
    ? path.resolve(explicitConfigPath)
    : path.join(resolvedRoot, 'wis.config.json');

  if (fs.existsSync(candidate)) {
    // A config symlink that leaves its own directory tree could feed parse errors from another file
    if (!isPathInsideRoot(path.dirname(candidate), candidate)) {
      throw new Error(
        `Invalid wis.config.json (${candidate}): the config file must not be a symbolic link that leaves the project root.`
      );
    }
    const rawText = fs.readFileSync(candidate, 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch (err) {
      throw new Error(
        `Invalid JSON in ${candidate}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    const effectiveRoot = explicitConfigPath ? path.dirname(candidate) : resolvedRoot;
    const validation = validateConfig(parsed, effectiveRoot);
    if (!validation.valid || !validation.config) {
      throw new Error(`Invalid wis.config.json (${candidate}): ${validation.errors.join(' ')}`);
    }
    return {
      config: validation.config,
      configPath: candidate,
      rootDir: effectiveRoot,
    };
  }

  if (explicitConfigPath) {
    throw new Error(`Config file not found: ${candidate}`);
  }

  const inferredName = path.basename(resolvedRoot) || 'My Website';
  return {
    config: createStarterConfig({ siteName: inferredName, siteUrl: 'https://example.com' }),
    configPath: null,
    rootDir: resolvedRoot,
  };
}
