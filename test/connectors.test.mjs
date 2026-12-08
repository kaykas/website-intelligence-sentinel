import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createStarterConfig } from '../dist/config.js';
import {
  AnthropicLlmConnector,
  BingIndexNowConnector,
  ClarityConnector,
  FirecrawlConnector,
  Ga4Connector,
  GscConnector,
  createConnectors,
  parseGscCsv,
} from '../dist/connectors/index.js';

test('parseGscCsv parses percentage CTR, quoted fields, and numeric positions', () => {
  const csv = [
    'Query,Page,Clicks,Impressions,CTR,Position',
    '"design system, pricing",https://example.com/services,15,500,3.00%,8.4',
    'brand studio guide,https://example.com/,4,200,2.0%,12.1',
  ].join('\n');

  const rows = parseGscCsv(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].query, 'design system, pricing');
  assert.equal(rows[0].ctr, 0.03);
  assert.equal(rows[0].position, 8.4);
  assert.equal(rows[1].impressions, 200);
});

test('default connector bundle operates in zero-key mock mode and reads local CSV', async () => {
  const cfg = createStarterConfig();
  const bundle = createConnectors(cfg, {});
  const statuses = bundle.statuses();
  assert.equal(statuses.length, 5);
  assert.ok(statuses.every((s) => s.mode === 'mock'));

  const csvPath = path.resolve('examples/studio-site/sample-gsc.csv');
  const rows = await bundle.searchConsole.fetchQueries({ siteUrl: cfg.siteUrl, csvPath });
  assert.ok(rows.length >= 6);

  const idx = await bundle.indexing.submitUrls({
    siteUrl: cfg.siteUrl,
    urls: ['https://example.com/'],
  });
  assert.equal(idx.accepted, true);

  const llm = await bundle.llm.complete({ prompt: 'Summarize SEO findings.' });
  assert.equal(llm.provider, 'mock');
  assert.ok(llm.text.includes('local-mock'));
});

test('env-var connectors report unconfigured when unset and live when populated', async () => {
  const emptyEnv = {};
  assert.equal(new GscConnector(emptyEnv).status().mode, 'unconfigured');
  assert.equal(new BingIndexNowConnector(emptyEnv).status().mode, 'unconfigured');
  assert.equal(new Ga4Connector(emptyEnv).status().mode, 'unconfigured');
  assert.equal(new ClarityConnector(emptyEnv).status().mode, 'unconfigured');
  assert.equal(new FirecrawlConnector(emptyEnv).status().mode, 'unconfigured');
  assert.equal(new AnthropicLlmConnector(emptyEnv).status().mode, 'unconfigured');

  const configuredEnv = {
    WIS_GSC_SITE_URL: 'https://example.com/',
    WIS_GSC_ACCESS_TOKEN: 'placeholder-token-value',
    WIS_INDEXNOW_KEY: 'placeholder-indexnow-key',
    WIS_GA4_PROPERTY_ID: '123456789',
    WIS_GA4_ACCESS_TOKEN: 'placeholder-ga4-token',
    WIS_CLARITY_PROJECT_ID: 'clarity-demo-id',
    WIS_CLARITY_API_TOKEN: 'placeholder-clarity-token',
    WIS_FIRECRAWL_API_KEY: 'placeholder-firecrawl-val',
    WIS_ANTHROPIC_API_KEY: 'placeholder-llm-val',
  };

  assert.equal(new GscConnector(configuredEnv).status().mode, 'live');
  assert.equal(new BingIndexNowConnector(configuredEnv).status().mode, 'live');
  assert.equal(new Ga4Connector(configuredEnv).status().mode, 'live');
  assert.equal(new ClarityConnector(configuredEnv).status().mode, 'live');
  assert.equal(new FirecrawlConnector(configuredEnv).status().mode, 'live');
  assert.equal(new AnthropicLlmConnector(configuredEnv).status().mode, 'live');

  // Unconfigured Anthropic connector gracefully falls back to mock without throwing
  const fallbackRes = await new AnthropicLlmConnector(emptyEnv).complete({ prompt: 'Hello' });
  assert.equal(fallbackRes.provider, 'mock');
});

test('FirecrawlConnector calls Firecrawl v2 scrape endpoint when configured', async () => {
  let calledUrl = '';
  let authHeader = '';
  const mockFetch = async (input, init) => {
    calledUrl = String(input);
    authHeader = String(init?.headers?.authorization ?? '');
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          markdown: '# Example Winery',
          metadata: { title: 'Example Winery', statusCode: 200 },
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  const fc = new FirecrawlConnector(
    { WIS_FIRECRAWL_API_KEY: 'fc-test-key' },
    { fetchImpl: mockFetch }
  );
  const page = await fc.scrapeUrl('https://example.com/wines');
  assert.equal(calledUrl, 'https://api.firecrawl.dev/v2/scrape');
  assert.equal(authHeader, 'Bearer fc-test-key');
  assert.equal(page.status, 200);
  assert.equal(page.title, 'Example Winery');
  assert.equal(page.markdown, '# Example Winery');
});
