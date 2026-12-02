import fs from 'node:fs';
import path from 'node:path';
import type { WisConfig } from '../config.js';
import type { SearchQueryRow } from '../connectors/types.js';
import { writeTextFileSafe } from '../safe-fs.js';
import { runSeoAudit, type PageSeoInventory } from './seo-audit.js';

export type OpportunityCategory =
  | 'striking-distance'
  | 'low-ctr'
  | 'uncovered-query'
  | 'cluster-gap';

export interface TopicOpportunity {
  id: string;
  slug: string;
  title: string;
  category: OpportunityCategory;
  priority: number;
  targetRoute: string;
  suggestedAction: string;
  rationale: string;
  sourceQuery?: string;
  metrics?: {
    impressions: number;
    clicks: number;
    ctr: number;
    position: number;
  };
  isNew: boolean;
}

export interface TopicLedgerEntry {
  slug: string;
  firstSeenAt: string;
  lastSeenAt: string;
  status: 'proposed' | 'in-progress' | 'published' | 'dismissed';
  category: OpportunityCategory;
}

export interface TopicLedger {
  schemaVersion: 1;
  updatedAt: string;
  entries: Record<string, TopicLedgerEntry>;
}

export interface TopicDiscoveryReport {
  siteName: string;
  siteUrl: string;
  generatedAt: string;
  existingPagesCount: number;
  queriesAnalyzed: number;
  opportunities: TopicOpportunity[];
  ledgerPath: string;
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function tokenize(text: string): Set<string> {
  const stopWords = new Set([
    'the',
    'and',
    'for',
    'with',
    'from',
    'that',
    'this',
    'your',
    'what',
    'how',
    'best',
    'into',
    'about',
  ]);
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !stopWords.has(w));
  return new Set(tokens);
}

function loadLedger(ledgerPath: string): TopicLedger {
  if (!fs.existsSync(ledgerPath)) {
    return { schemaVersion: 1, updatedAt: new Date().toISOString(), entries: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf8')) as Partial<TopicLedger>;
    if (
      parsed &&
      parsed.schemaVersion === 1 &&
      parsed.entries &&
      typeof parsed.entries === 'object' &&
      !Array.isArray(parsed.entries)
    ) {
      return {
        schemaVersion: 1,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
        entries: parsed.entries,
      };
    }
  } catch {
    // Re-initialize corrupt ledger cleanly
  }
  return { schemaVersion: 1, updatedAt: new Date().toISOString(), entries: {} };
}

function saveLedger(ledgerPath: string, ledger: TopicLedger, rootDir?: string): void {
  // Never follows a symlinked ledger file; rootDir adds a containment check for the default path
  writeTextFileSafe(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`, { rootDir });
}

const TOPIC_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,159}$/;

/** Trims and validates a ledger slug (lowercase letters, digits, and hyphens). */
export function normalizeTopicSlug(slug: string): string {
  const clean = slug.trim().toLowerCase();
  if (!TOPIC_SLUG_RE.test(clean)) {
    throw new Error(
      `Invalid topic slug "${clean.slice(0, 80)}": use the lowercase slug shown by \`wis topics\` (letters, digits, hyphens).`
    );
  }
  return clean;
}

function findBestMatchingPage(query: string, pages: PageSeoInventory[]): PageSeoInventory | null {
  const qTokens = tokenize(query);
  if (qTokens.size === 0) return null;

  let bestPage: PageSeoInventory | null = null;
  let bestOverlap = 0;

  for (const page of pages) {
    const corpus = [
      page.route,
      page.title ?? '',
      page.metaDescription ?? '',
      ...page.headings.map((h) => h.text),
    ].join(' ');
    const pTokens = tokenize(corpus);
    let overlap = 0;
    for (const token of qTokens) {
      if (pTokens.has(token)) overlap += 1;
    }
    const ratio = overlap / qTokens.size;
    if (overlap >= 1 && ratio > bestOverlap) {
      bestOverlap = ratio;
      bestPage = page;
    }
  }

  return bestOverlap >= 0.4 ? bestPage : null;
}

export interface TopicDiscoveryOptions {
  queries?: SearchQueryRow[];
  limit?: number;
  ledgerPath?: string;
  writeLedger?: boolean;
  precomputedPages?: PageSeoInventory[];
  markPublished?: string[];
  markDismissed?: string[];
}

export function updateTopicStatus(
  ledgerPath: string,
  slug: string,
  status: TopicLedgerEntry['status'],
  category: OpportunityCategory = 'cluster-gap'
): TopicLedgerEntry {
  if (!slug.trim()) {
    throw new Error('Topic slug must be non-empty.');
  }
  const normalizedSlug = normalizeTopicSlug(slug);
  const ledger = loadLedger(ledgerPath);
  const now = new Date().toISOString();
  const existing = ledger.entries[normalizedSlug];
  const updated: TopicLedgerEntry = {
    slug: normalizedSlug,
    firstSeenAt: existing?.firstSeenAt ?? now,
    lastSeenAt: now,
    status,
    category: existing?.category ?? category,
  };
  ledger.entries[normalizedSlug] = updated;
  ledger.updatedAt = now;
  saveLedger(ledgerPath, ledger);
  return updated;
}

export function discoverTopicOpportunities(
  rootDir: string,
  config: WisConfig,
  options: TopicDiscoveryOptions = {}
): TopicDiscoveryReport {
  const resolvedRoot = path.resolve(rootDir);
  const pages = options.precomputedPages ?? runSeoAudit(resolvedRoot, config).pages;
  const queries = options.queries ?? [];
  const ledgerPath =
    options.ledgerPath ?? path.join(resolvedRoot, config.stateDir, 'topics-ledger.json');
  if (
    options.limit !== undefined &&
    (!Number.isInteger(options.limit) || options.limit < 1)
  ) {
    throw new Error('Topic limit must be a positive integer.');
  }
  // Validate every status update before touching the ledger so a typo changes nothing
  const publishSlugs = (options.markPublished ?? [])
    .filter((s) => s.trim())
    .map(normalizeTopicSlug);
  const dismissSlugs = (options.markDismissed ?? [])
    .filter((s) => s.trim())
    .map(normalizeTopicSlug);

  const ledger = loadLedger(ledgerPath);
  const now = new Date().toISOString();

  for (const clean of publishSlugs) {
    const prev = ledger.entries[clean];
    ledger.entries[clean] = {
      slug: clean,
      firstSeenAt: prev?.firstSeenAt ?? now,
      lastSeenAt: now,
      status: 'published',
      category: prev?.category ?? 'cluster-gap',
    };
  }

  for (const clean of dismissSlugs) {
    const prev = ledger.entries[clean];
    ledger.entries[clean] = {
      slug: clean,
      firstSeenAt: prev?.firstSeenAt ?? now,
      lastSeenAt: now,
      status: 'dismissed',
      category: prev?.category ?? 'cluster-gap',
    };
  }

  const candidates: Omit<TopicOpportunity, 'isNew'>[] = [];
  const seenSlugs = new Set<string>();

  const pushCandidate = (opp: Omit<TopicOpportunity, 'isNew'>): void => {
    if (seenSlugs.has(opp.slug)) return;
    seenSlugs.add(opp.slug);
    candidates.push(opp);
  };

  // 1. Analyze Search Console query rows
  for (const row of queries) {
    const qSlug = slugify(row.query);
    if (!qSlug) continue;
    const matchedPage = findBestMatchingPage(row.query, pages);

    if (row.position >= 4 && row.position <= 20 && row.impressions >= 40) {
      const priority = Math.min(
        98,
        Math.round(55 + Math.min(25, Math.log10(row.impressions + 1) * 9) + (21 - row.position))
      );
      const targetRoute = matchedPage ? matchedPage.route : `/guides/${qSlug}`;
      pushCandidate({
        id: `sd-${qSlug}`,
        slug: `striking-distance-${qSlug}`,
        title: `Capture striking-distance query: "${row.query}"`,
        category: 'striking-distance',
        priority,
        targetRoute,
        suggestedAction: matchedPage
          ? `Expand ${matchedPage.route} with a dedicated H2 section, concise answer block, and FAQ covering "${row.query}".`
          : `Publish a focused page at ${targetRoute} directly answering "${row.query}".`,
        rationale: `Ranking at average position ${row.position} with ${row.impressions} impressions and ${row.clicks} clicks.`,
        sourceQuery: row.query,
        metrics: {
          impressions: row.impressions,
          clicks: row.clicks,
          ctr: row.ctr,
          position: row.position,
        },
      });
    } else if (row.impressions >= 150 && row.position > 0 && row.position <= 10 && row.ctr < 0.03) {
      const priority = Math.min(
        95,
        Math.round(60 + Math.min(25, Math.log10(row.impressions + 1) * 9))
      );
      const targetRoute = matchedPage ? matchedPage.route : row.page || '/';
      pushCandidate({
        id: `ctr-${qSlug}`,
        slug: `low-ctr-${qSlug}`,
        title: `Improve snippet CTR for "${row.query}"`,
        category: 'low-ctr',
        priority,
        targetRoute,
        suggestedAction: `Rewrite <title> and meta description on ${targetRoute} with concrete proof and direct query alignment.`,
        rationale: `High visibility (${row.impressions} impressions at position ${row.position}) but CTR is ${(row.ctr * 100).toFixed(1)}%.`,
        sourceQuery: row.query,
        metrics: {
          impressions: row.impressions,
          clicks: row.clicks,
          ctr: row.ctr,
          position: row.position,
        },
      });
    } else if (!matchedPage && row.impressions >= 30) {
      const priority = Math.min(86, Math.round(45 + Math.log10(row.impressions + 1) * 12));
      pushCandidate({
        id: `gap-${qSlug}`,
        slug: `uncovered-${qSlug}`,
        title: `Create missing page for "${row.query}"`,
        category: 'uncovered-query',
        priority,
        targetRoute: `/guides/${qSlug}`,
        suggestedAction: `Draft an original guide at /guides/${qSlug} with examples, pricing/scope clarity, and structured FAQ markup.`,
        rationale: `${row.impressions} impressions with no matching page heading or route in local inventory.`,
        sourceQuery: row.query,
        metrics: {
          impressions: row.impressions,
          clicks: row.clicks,
          ctr: row.ctr,
          position: row.position,
        },
      });
    }
  }

  // 2. Structural evergreen cluster gap detection from local page inventory
  const allText = pages
    .map((p) => `${p.route} ${p.title ?? ''} ${p.headings.map((h) => h.text).join(' ')}`)
    .join(' ')
    .toLowerCase();

  const clusterChecks: Array<{
    slug: string;
    regex: RegExp;
    title: string;
    targetRoute: string;
    priority: number;
    action: string;
    rationale: string;
  }> = [
    {
      slug: 'cluster-faq-hub',
      regex: /\bfaq\b|frequently asked/,
      title: `Publish a dedicated FAQ page for ${config.siteName}`,
      targetRoute: '/faq',
      priority: 72,
      action: 'Add /faq with direct Q&A pairs and FAQPage JSON-LD so search and AI answer engines can cite clear answers.',
      rationale: 'No FAQ route or FAQ section detected across local site inventory.',
    },
    {
      slug: 'cluster-comparison-guide',
      regex: /\bcompare\b|\bcomparison\b|\bversus\b|\bvs\b|\bpricing\b/,
      title: 'Add a transparent scope, pricing, and comparison guide',
      targetRoute: '/pricing',
      priority: 68,
      action: 'Create /pricing or a buyer comparison guide comparing engagement options, timelines, and deliverables.',
      rationale: 'No pricing or side-by-side comparison page found in local site routes.',
    },
    {
      slug: 'cluster-case-studies',
      regex: /case[- ]stud|portfolio|client work|results/,
      title: 'Build a proof and case studies hub',
      targetRoute: '/case-studies',
      priority: 64,
      action: 'Publish structured case studies with measurable outcomes, before/after metrics, and clear deliverables.',
      rationale: 'No case-study or project proof hub detected in site inventory.',
    },
  ];

  for (const check of clusterChecks) {
    if (!check.regex.test(allText)) {
      pushCandidate({
        id: check.slug,
        slug: check.slug,
        title: check.title,
        category: 'cluster-gap',
        priority: check.priority,
        targetRoute: check.targetRoute,
        suggestedAction: check.action,
        rationale: check.rationale,
      });
    }
  }

  // Sort deterministically by priority descending, then slug ascending
  candidates.sort(
    (a, b) => b.priority - a.priority || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0)
  );

  const opportunities: TopicOpportunity[] = [];

  for (const cand of candidates) {
    // The limit counts open opportunities, so published and dismissed topics never use up a slot
    if (options.limit !== undefined && opportunities.length >= options.limit) break;
    const existing = Object.prototype.hasOwnProperty.call(ledger.entries, cand.slug)
      ? ledger.entries[cand.slug]
      : undefined;
    if (existing && (existing.status === 'published' || existing.status === 'dismissed')) {
      continue;
    }
    const isNew = !existing;
    ledger.entries[cand.slug] = {
      slug: cand.slug,
      firstSeenAt: existing?.firstSeenAt ?? now,
      lastSeenAt: now,
      status: existing?.status ?? 'proposed',
      category: cand.category,
    };
    opportunities.push({ ...cand, isNew });
  }

  ledger.updatedAt = now;
  if (options.writeLedger !== false) {
    saveLedger(ledgerPath, ledger, options.ledgerPath ? undefined : resolvedRoot);
  }

  return {
    siteName: config.siteName,
    siteUrl: config.siteUrl,
    generatedAt: now,
    existingPagesCount: pages.length,
    queriesAnalyzed: queries.length,
    opportunities,
    ledgerPath,
  };
}
