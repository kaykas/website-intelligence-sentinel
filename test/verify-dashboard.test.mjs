import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../dist/config.js';
import { createConnectors } from '../dist/connectors/index.js';
import { getLedgerPath, readReceipts } from '../dist/contracts.js';
import { auditAeoSubstrate } from '../dist/protocols/aeo-geo.js';
import { writeDashboardHtml } from '../dist/protocols/dashboard.js';
import { runQualityGates } from '../dist/protocols/quality-gates.js';
import { runSeoAudit } from '../dist/protocols/seo-audit.js';
import { discoverTopicOpportunities } from '../dist/protocols/topics.js';
import { verifyLiveSite } from '../dist/protocols/verify.js';

function startTestServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

test('verifyLiveSite emits CLOSED_VERIFIED on healthy server and FIXED_UNVERIFIED on broken server', async () => {
  const { server: goodServer, url: goodUrl } = await startTestServer((req, res) => {
    if (req.url === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('User-agent: *\nAllow: /\n');
      return;
    }
    if (req.url === '/llms.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('# Northstar Studio\n\n> Clean studio site.\n');
      return;
    }
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!DOCTYPE html><html><head>
      <title>Northstar Studio</title>
      <meta name="description" content="Independent web studio building fast websites.">
      <link rel="canonical" href="${goodUrl}/">
    </head><body><h1>Northstar Studio</h1></body></html>`);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found');
  });

  const { server: badServer, url: badUrl } = await startTestServer((req, res) => {
    if (req.url === '/llms.txt') {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><body>Application error: a client-side exception occurred</body></html>');
  });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-verify-'));
  try {
    const okReport = await verifyLiveSite(goodUrl, {
      routes: ['/'],
      recordReceipt: true,
      rootDir: tmp,
    });
    assert.equal(okReport.passed, true);
    assert.equal(okReport.state, 'CLOSED_VERIFIED');

    const failReport = await verifyLiveSite(badUrl, {
      routes: ['/'],
      recordReceipt: true,
      rootDir: tmp,
    });
    assert.equal(failReport.passed, false);
    assert.equal(failReport.state, 'FIXED_UNVERIFIED');

    const receipts = readReceipts(getLedgerPath(tmp));
    assert.equal(receipts.length, 2);
    assert.equal(receipts[0].state, 'CLOSED_VERIFIED');
    assert.equal(receipts[1].state, 'FIXED_UNVERIFIED');
  } finally {
    goodServer.close();
    badServer.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('generated wis-dashboard.html passes wis gate with zero findings', async () => {
  const studioDir = path.resolve('examples/studio-site');
  const { config, rootDir } = loadConfig(studioDir);
  const connectors = createConnectors(config);
  const seo = runSeoAudit(rootDir, config);
  const aeo = auditAeoSubstrate(rootDir, config, seo.pages);
  const queries = await connectors.searchConsole.fetchQueries({
    siteUrl: config.siteUrl,
    csvPath: path.join(studioDir, 'sample-gsc.csv'),
  });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-dash-'));
  try {
    const topics = discoverTopicOpportunities(rootDir, config, {
      queries,
      ledgerPath: path.join(tmp, 'topics-ledger.json'),
      precomputedPages: seo.pages,
    });
    const gates = runQualityGates([path.join(rootDir, 'src'), path.join(rootDir, 'public')], {
      baseDir: rootDir,
    });
    const outPath = path.join(tmp, 'wis-dashboard.html');
    writeDashboardHtml(outPath, {
      config,
      seo,
      aeo,
      topics,
      gates,
      connectors: connectors.statuses(),
      receipts: [],
      generatedAt: new Date().toISOString(),
    });

    const dashGate = runQualityGates([outPath]);
    assert.equal(
      dashGate.pass,
      true,
      `Dashboard failed quality gate: ${JSON.stringify(dashGate.results, null, 2)}`
    );
    assert.equal(dashGate.totalFindings, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
