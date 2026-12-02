import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import {
  WIS_VERSION,
  createStarterConfig,
  discoverTopicOpportunities,
  generateSitemapXml,
  initAeoSubstrate,
  LocalCrawlerConnector,
  renderDashboardHtml,
  runQualityGates,
  runSeoAudit,
  startMcpStdioServer,
  updateTopicStatus,
  verifyLiveSite,
} from '../dist/index.js';

const execFileAsync = promisify(execFile);
const BIN = path.resolve('bin/wis.mjs');

test('v0.2: verifyLiveSite blocks SSRF redirects before issuing hop and LocalCrawlerConnector rejects metadata URLs', async () => {
  const requestedUrls = [];
  const mockFetch = async (url) => {
    const str = String(url);
    requestedUrls.push(str);
    return new Response('', {
      status: 302,
      headers: { location: 'http://169.254.169.254/latest/meta-data/' },
    });
  };

  const report = await verifyLiveSite('https://safe.example.com', {
    routes: ['/'],
    fetchImpl: mockFetch,
  });

  assert.equal(report.passed, false);
  // None of the requests may ever reach 169.254.169.254
  assert.equal(
    requestedUrls.some((u) => u.includes('169.254.169.254')),
    false
  );
  assert.ok(
    report.checks[0].failureReason?.includes('Blocked verification URL')
  );

  const crawler = new LocalCrawlerConnector();
  await assert.rejects(
    () => crawler.scrapeUrl('http://169.254.169.254/latest/meta-data/'),
    /Blocked verification URL/
  );
  await assert.rejects(
    () => crawler.scrapeUrl('http://0.0.0.0:8080/'),
    /Blocked verification URL/
  );
});

test('v0.2: startMcpStdioServer handles lowercase multi-header Content-Length with multi-byte UTF-8 and enforces size cap', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let rawOut = '';
  output.setEncoding('utf8');
  output.on('data', (chunk) => {
    rawOut += chunk;
  });

  const serverDone = startMcpStdioServer({
    defaultDir: path.resolve('examples/studio-site'),
    input,
    output,
    maxMessageBytes: 1024,
  });

  // 1. Multi-header lowercase content-length with multi-byte UTF-8 characters ("Café ☕")
  const initBody = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { clientInfo: { name: 'Café ☕', version: '1.0' } },
  });
  const initBytes = Buffer.byteLength(initBody, 'utf8');
  input.write(
    `Content-Type: application/vscode-jsonrpc; charset=utf-8\r\ncontent-length: ${initBytes}\r\n\r\n${initBody}`
  );

  // 2. Oversized Content-Length (> 1024 cap) returns JSON-RPC -32600 Invalid Request cleanly
  input.write(`Content-Length: 999999\r\n\r\n`);
  input.end();

  await serverDone;

  assert.ok(rawOut.includes(`"version":"${WIS_VERSION}"`));
  assert.ok(rawOut.includes('"-32600"') || rawOut.includes('-32600'));
});

test('v0.2: wis init --claude merges mcpServers.wis into existing .mcp.json without deleting other MCP servers', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-mcp-merge-'));
  try {
    fs.writeFileSync(
      path.join(tmp, '.mcp.json'),
      JSON.stringify(
        {
          mcpServers: {
            github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] },
          },
        },
        null,
        2
      ),
      'utf8'
    );

    await execFileAsync(process.execPath, [
      BIN,
      'init',
      '--dir',
      tmp,
      '--name',
      'Merge Studio',
      '--url',
      'https://example.com',
      '--claude',
    ]);

    const merged = JSON.parse(fs.readFileSync(path.join(tmp, '.mcp.json'), 'utf8'));
    assert.ok(merged.mcpServers.github, 'preserved existing github MCP server');
    assert.ok(merged.mcpServers.wis, 'added wis MCP server');
    assert.equal(merged.mcpServers.wis.command, 'node');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.2: sitemap generation (standalone CLI and aeo-init --with-sitemap) produces valid XML and lifts SEO score to 100', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-sitemap-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'src', 'index.html'),
      `<!DOCTYPE html><html><head>
        <title>Northstar Architecture Studio</title>
        <meta name="description" content="Independent architecture studio designing durable civic spaces and homes.">
        <link rel="canonical" href="https://example.com/">
      </head><body><h1>Northstar Architecture Studio</h1><a href="/projects">Projects</a></body></html>`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(tmp, 'src', 'projects.html'),
      `<!DOCTYPE html><html><head>
        <title>Selected Projects | Northstar Studio</title>
        <meta name="description" content="Completed residential and civic projects across Northern California.">
        <link rel="canonical" href="https://example.com/projects">
      </head><body><h1>Selected Projects</h1></body></html>`,
      'utf8'
    );

    const cfg = createStarterConfig({
      siteName: 'Northstar Studio',
      siteUrl: 'https://example.com',
      contentDirs: ['src'],
    });

    const aeoRes = initAeoSubstrate(tmp, cfg, { includeSitemap: true });
    assert.equal(aeoRes.written.length, 4);
    assert.equal(fs.existsSync(path.join(tmp, 'public', 'sitemap.xml')), true);

    const xml = fs.readFileSync(path.join(tmp, 'public', 'sitemap.xml'), 'utf8');
    assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.ok(xml.includes('<loc>https://example.com/</loc>'));
    assert.ok(xml.includes('<loc>https://example.com/projects</loc>'));

    const seo = runSeoAudit(tmp, cfg);
    assert.equal(seo.hasSitemap, true);
    assert.equal(seo.score, 100);

    // Also test standalone CLI `wis sitemap --dry-run --json`
    const { stdout } = await execFileAsync(process.execPath, [
      BIN,
      'sitemap',
      '--dir',
      tmp,
      '--force',
      '--dry-run',
      '--json',
    ]);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.urlCount, 2);
    assert.equal(parsed.dryRun, true);
    assert.ok(generateSitemapXml(cfg, seo.pages).includes('<urlset'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.2: SvelteKit route discovery, <Link href> + Markdown broken-link checks, and relative_canonical warning', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-svelte-links-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src', 'routes', '(marketing)', 'pricing'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'src', 'components'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'content'), { recursive: true });

    // Helper Svelte component outside +page.svelte must be ignored
    fs.writeFileSync(
      path.join(tmp, 'src', 'components', 'Card.svelte'),
      '<div>Helper component</div>',
      'utf8'
    );

    // SvelteKit root +page.svelte with JSX/component <Link href="/missing-route"> and relative canonical
    fs.writeFileSync(
      path.join(tmp, 'src', 'routes', '+page.svelte'),
      `<svelte:head>
        <title>Studio Home | SvelteKit App</title>
        <meta name="description" content="SvelteKit site tested by Website Intelligence Sentinel SEO audit.">
        <link rel="canonical" href="/">
      </svelte:head>
      <h1>Studio Home</h1>
      <Link href="/pricing">Valid route</Link>
      <Link href="/broken-component-link">Broken Link component</Link>`,
      'utf8'
    );

    // SvelteKit grouped route (marketing)/pricing/+page.svelte -> /pricing
    fs.writeFileSync(
      path.join(tmp, 'src', 'routes', '(marketing)', 'pricing', '+page.svelte'),
      `<svelte:head>
        <title>Pricing Plans | SvelteKit App</title>
        <meta name="description" content="Transparent monthly and project pricing for design and engineering.">
        <link rel="canonical" href="https://example.com/pricing">
      </svelte:head>
      <h1>Pricing Plans</h1>`,
      'utf8'
    );

    // Markdown page with broken [Guide](/missing-guide) link (and code-fenced fake link ignored)
    fs.writeFileSync(
      path.join(tmp, 'content', 'notes.md'),
      `---
title: Studio Field Notes and Process
description: Field notes on accessible typography, layout systems, and static performance.
canonical: https://example.com/notes
---
# Studio Field Notes

Read our [pricing page](/pricing) or [missing guide](/missing-guide).

\`\`\`markdown
[ignored code block link](/should-not-fire)
\`\`\`
`,
      'utf8'
    );

    const cfg = createStarterConfig({
      siteName: 'Svelte Studio',
      siteUrl: 'https://example.com',
      contentDirs: ['src', 'content'],
    });
    const seo = runSeoAudit(tmp, cfg);
    const routes = seo.pages.map((p) => p.route).sort();
    assert.deepEqual(routes, ['/', '/notes', '/pricing']);

    const codes = seo.findings.map((f) => f.code);
    assert.ok(codes.includes('relative_canonical'), 'flags relative canonical URL');
    const brokenMessages = seo.findings
      .filter((f) => f.code === 'broken_local_link')
      .map((f) => f.message)
      .join(' | ');
    assert.ok(brokenMessages.includes('/broken-component-link'), 'catches broken <Link href>');
    assert.ok(brokenMessages.includes('/missing-guide'), 'catches broken Markdown link');
    assert.equal(brokenMessages.includes('/should-not-fire'), false, 'skips fenced code links');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.2: wis gate --staged checks only git-staged files and ignores unstaged working-tree edits', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-staged-gate-'));
  try {
    execFileSync('git', ['init'], { cwd: tmp, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmp });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: tmp });

    fs.writeFileSync(path.join(tmp, 'clean.md'), '# Clean Note\n\nDirect prose with clear facts.\n', 'utf8');
    // Unstaged file has AI slop — must be ignored by --staged!
    fs.writeFileSync(
      path.join(tmp, 'unstaged-dirty.md'),
      '# Draft\n\nIn today\'s fast-paced world, this serves as a testament to seamless work.\n',
      'utf8'
    );

    execFileSync('git', ['add', 'clean.md'], { cwd: tmp });

    const { stdout } = await execFileAsync(process.execPath, [
      BIN,
      'gate',
      '--dir',
      tmp,
      '--staged',
      '--json',
    ]);
    const passReport = JSON.parse(stdout);
    assert.equal(passReport.pass, true);
    assert.equal(passReport.filesChecked, 1);

    // Now stage the dirty file and confirm --staged blocks exit 1
    execFileSync('git', ['add', 'unstaged-dirty.md'], { cwd: tmp });
    await assert.rejects(
      () =>
        execFileAsync(process.execPath, [BIN, 'gate', '--dir', tmp, '--staged', '--json']),
      (err) => {
        assert.equal(err.code, 1);
        const failReport = JSON.parse(err.stdout);
        assert.equal(failReport.pass, false);
        assert.equal(failReport.filesChecked, 2);
        return true;
      }
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.2: topic lifecycle status updates (--complete / --dismiss) and dashboard javascript: href guard', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-topic-status-'));
  try {
    const cfg = createStarterConfig({ siteName: 'Topic Studio', siteUrl: 'https://example.com' });
    const ledgerPath = path.join(tmp, 'topics-ledger.json');

    const initial = discoverTopicOpportunities(tmp, cfg, { ledgerPath });
    assert.ok(initial.opportunities.some((o) => o.slug === 'cluster-faq-hub'));

    updateTopicStatus(ledgerPath, 'cluster-faq-hub', 'published');
    const afterComplete = discoverTopicOpportunities(tmp, cfg, {
      ledgerPath,
      markDismissed: ['cluster-case-studies'],
    });
    const remainingSlugs = afterComplete.opportunities.map((o) => o.slug);
    assert.equal(remainingSlugs.includes('cluster-faq-hub'), false);
    assert.equal(remainingSlugs.includes('cluster-case-studies'), false);

    // Dashboard safeHttpHref guard against javascript: URLs
    const seo = runSeoAudit(tmp, cfg);
    const gates = runQualityGates([tmp]);
    const html = renderDashboardHtml({
      config: { ...cfg, siteUrl: 'javascript:alert(1)' },
      seo,
      aeo: {
        siteName: 'Topic Studio',
        siteUrl: 'javascript:alert(1)',
        auditedAt: new Date().toISOString(),
        score: 50,
        hasLlmsTxt: false,
        hasLlmsFullTxt: false,
        hasAiInstructions: false,
        jsonLdPagesCount: 0,
        jsonLdTypes: [],
        robotsPolicy: {
          present: false,
          blockedTrainCrawlers: [],
          missingTrainBlocks: [],
          allowedCiteCrawlers: [],
          missingCiteAllows: [],
          hasSitemapDirective: false,
        },
        findings: [],
      },
      topics: afterComplete,
      gates,
      connectors: [],
      receipts: [],
      generatedAt: new Date().toISOString(),
    });
    assert.equal(html.includes('href="javascript:'), false);
    assert.ok(html.includes('href="#"'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
