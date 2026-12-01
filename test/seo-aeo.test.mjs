import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStarterConfig, loadConfig } from '../dist/config.js';
import { auditAeoSubstrate, initAeoSubstrate } from '../dist/protocols/aeo-geo.js';
import { runSeoAudit } from '../dist/protocols/seo-audit.js';

test('SEO and AEO audits score cleanly on examples/studio-site', () => {
  const studioDir = path.resolve('examples/studio-site');
  const { config, rootDir } = loadConfig(studioDir);

  const seo = runSeoAudit(rootDir, config);
  assert.equal(seo.pagesScanned, 4);
  assert.equal(seo.hasSitemap, true);
  assert.equal(seo.hasRobotsTxt, true);
  assert.equal(seo.score, 100);
  assert.equal(seo.findings.length, 0);

  const aeo = auditAeoSubstrate(rootDir, config, seo.pages);
  assert.equal(aeo.hasLlmsTxt, true);
  assert.equal(aeo.hasLlmsFullTxt, true);
  assert.equal(aeo.robotsPolicy.missingTrainBlocks.length, 0);
  assert.equal(aeo.robotsPolicy.missingCiteAllows.length, 0);
  assert.ok(aeo.jsonLdPagesCount >= 2);
  assert.ok(aeo.score >= 95);
});

test('SEO audit detects missing metadata, broken links, and heading skips', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-seo-bad-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'src', 'index.html'),
      '<html><body><h4>Skipped heading</h4><a href="/missing-page">Broken</a></body></html>',
      'utf8'
    );
    const cfg = createStarterConfig({ contentDirs: ['src'] });
    const seo = runSeoAudit(tmp, cfg);
    const codes = new Set(seo.findings.map((f) => f.code));
    assert.ok(codes.has('missing_title'));
    assert.ok(codes.has('missing_meta_description'));
    assert.ok(codes.has('missing_canonical'));
    assert.ok(codes.has('missing_h1'));
    assert.ok(codes.has('broken_local_link'));
    assert.ok(codes.has('missing_robots_txt'));
    assert.ok(seo.score < 50);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('initAeoSubstrate scaffolds llms.txt, llms-full.txt, and train-vs-cite robots.txt', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-aeo-init-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'src', 'index.html'),
      `<!DOCTYPE html><html><head>
        <title>Sample Studio Home</title>
        <meta name="description" content="Sample studio building accessible websites for teams.">
        <link rel="canonical" href="https://example.com/">
      </head><body><h1>Sample Studio</h1></body></html>`,
      'utf8'
    );

    const cfg = createStarterConfig({
      siteName: 'Sample Studio',
      siteUrl: 'https://example.com',
      contentDirs: ['src'],
    });

    const dry = initAeoSubstrate(tmp, cfg, { dryRun: true });
    assert.equal(dry.written.length, 3);
    assert.equal(fs.existsSync(path.join(tmp, 'public', 'llms.txt')), false);

    const real = initAeoSubstrate(tmp, cfg);
    assert.equal(real.written.length, 3);
    assert.equal(fs.existsSync(path.join(tmp, 'public', 'llms.txt')), true);
    assert.equal(fs.existsSync(path.join(tmp, 'public', 'llms-full.txt')), true);
    assert.equal(fs.existsSync(path.join(tmp, 'public', 'robots.txt')), true);

    const audit = auditAeoSubstrate(tmp, cfg);
    assert.equal(audit.hasLlmsTxt, true);
    assert.equal(audit.hasLlmsFullTxt, true);
    assert.equal(audit.robotsPolicy.missingTrainBlocks.length, 0);
    assert.equal(audit.robotsPolicy.missingCiteAllows.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
