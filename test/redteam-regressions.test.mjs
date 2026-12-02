import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createStarterConfig, loadConfig, validateConfig } from '../dist/config.js';
import { parseGscCsv } from '../dist/connectors/index.js';
import { readReceipts } from '../dist/contracts.js';
import { auditAeoSubstrate } from '../dist/protocols/aeo-geo.js';
import { renderDashboardHtml } from '../dist/protocols/dashboard.js';
import {
  getDefaultGateTargets,
  runQualityGates,
  scanCopyTells,
  scanDesignTells,
  scrubCopyText,
} from '../dist/protocols/quality-gates.js';
import { runSeoAudit } from '../dist/protocols/seo-audit.js';
import { discoverTopicOpportunities } from '../dist/protocols/topics.js';
import { verifyLiveSite } from '../dist/protocols/verify.js';

const execFileAsync = promisify(execFile);
const BIN = path.resolve('bin/wis.mjs');

test('C1/C2: bin/wis.mjs prints friendly build message when dist is missing and package metadata is complete', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  assert.equal(pkg.scripts.prepare, 'npm run build');
  assert.equal(
    pkg.repository.url,
    'https://github.com/kaykas/website-intelligence-sentinel.git'
  );
  assert.equal(
    pkg.homepage,
    'https://github.com/kaykas/website-intelligence-sentinel#readme'
  );
  assert.equal(
    pkg.bugs.url,
    'https://github.com/kaykas/website-intelligence-sentinel/issues'
  );
  assert.ok(pkg.keywords.includes('website-audit'));
  assert.ok(pkg.keywords.includes('quality-gates'));

  // L7: dist should not contain sourceMap .map files
  const distFiles = fs.readdirSync(path.resolve('dist'), { recursive: true }).map(String);
  assert.equal(
    distFiles.some((f) => f.endsWith('.map')),
    false,
    'Expected dist/ to have zero .map files'
  );

  // Verify bin/wis.mjs error handling when dist/cli.js is absent
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-nobuild-'));
  try {
    fs.mkdirSync(path.join(tmp, 'bin'), { recursive: true });
    fs.copyFileSync(BIN, path.join(tmp, 'bin', 'wis.mjs'));
    await assert.rejects(
      execFileAsync(process.execPath, [path.join(tmp, 'bin', 'wis.mjs'), '--version'], {
        encoding: 'utf8',
      }),
      (err) => {
        assert.equal(err.code, 1);
        assert.ok(err.stderr.includes('WIS has not been built yet. Run "npm run build"'));
        return true;
      }
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('C1: git+file:// install triggers prepare script to build dist/ cleanly in a consumer repo', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-git-install-'));
  const repoDir = path.join(tmpRoot, 'repo');
  const consumerDir = path.join(tmpRoot, 'consumer');
  try {
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(consumerDir, { recursive: true });

    // Copy package sources WITHOUT dist/ to verify prepare builds dist/ on install
    for (const item of [
      'package.json',
      'package-lock.json',
      'tsconfig.json',
      'README.md',
      'LICENSE',
      'bin',
      'src',
      'claude-kit',
    ]) {
      fs.cpSync(path.resolve(item), path.join(repoDir, item), { recursive: true });
    }

    await execFileAsync('git', ['init'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.name', 'Test Bot'], { cwd: repoDir });
    await execFileAsync('git', ['add', '-A'], { cwd: repoDir });
    await execFileAsync('git', ['commit', '-m', 'test snapshot'], { cwd: repoDir });

    fs.writeFileSync(
      path.join(consumerDir, 'package.json'),
      JSON.stringify({ name: 'consumer-test', private: true, version: '0.0.1' }, null, 2),
      'utf8'
    );

    await execFileAsync(
      'npm',
      ['install', '-D', '--no-audit', '--no-fund', `git+file://${repoDir}`],
      { cwd: consumerDir, timeout: 120_000 }
    );

    assert.equal(
      fs.existsSync(path.join(consumerDir, 'node_modules', 'wis-oss', 'dist', 'cli.js')),
      true,
      'prepare script must build dist/cli.js on git+file:// install'
    );

    const { stdout } = await execFileAsync(
      process.execPath,
      [path.join(consumerDir, 'node_modules', 'wis-oss', 'bin', 'wis.mjs'), '--version'],
      { cwd: consumerDir, encoding: 'utf8' }
    );
    const expectedPkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
    assert.ok(stdout.includes(`wis-oss ${expectedPkg.version}`));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('H1/L3/M5: config rejects path escapes, non-existent baseDir, and non-string crawler/route entries', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-cfg-sec-'));
  try {
    const base = createStarterConfig();

    assert.equal(validateConfig({ ...base, publicDir: '../etc' }).valid, false);
    assert.equal(validateConfig({ ...base, publicDir: '/etc/passwd' }).valid, false);
    assert.equal(validateConfig({ ...base, stateDir: '../../tmp' }).valid, false);
    assert.equal(validateConfig({ ...base, contentDirs: ['src', '../secrets'] }).valid, false);
    assert.equal(
      validateConfig({
        ...base,
        aeo: { ...base.aeo, trainCrawlers: ['GPTBot', 123] },
      }).valid,
      false
    );
    assert.equal(
      validateConfig({
        ...base,
        aeo: { ...base.aeo, citeCrawlers: [null] },
      }).valid,
      false
    );
    assert.equal(validateConfig({ ...base, routes: ['/', 42] }).valid, false);

    // loadConfig throws cleanly on non-existent baseDir (L3)
    const missingDir = path.join(tmp, 'does-not-exist');
    assert.throws(() => loadConfig(missingDir), /does not exist/i);

    // loadConfig rejects escaping wis.config.json on disk
    fs.writeFileSync(
      path.join(tmp, 'wis.config.json'),
      JSON.stringify({ ...base, publicDir: '../escape' }),
      'utf8'
    );
    assert.throws(() => loadConfig(tmp), /Invalid wis\.config\.json/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M1/L5: parseGscCsv never echoes raw headers, clamps CTR, rejects non-finite numbers, and supports ; delimiter', () => {
  assert.throws(
    () => parseGscCsv('SUPER_SECRET_PASSWORD,OTHER_SECRET\nfoo,bar\n'),
    (err) => {
      assert.equal(err.message, "Invalid GSC CSV: required 'query' column header not found.");
      assert.equal(err.message.includes('SUPER_SECRET_PASSWORD'), false);
      return true;
    }
  );

  // Rejects non-finite numeric values without echoing contents
  assert.throws(
    () => parseGscCsv('Query,Clicks,Impressions,CTR,Position\nwidget,NaN,100,2%,5\n'),
    /non-finite/i
  );
  assert.throws(
    () => parseGscCsv('Query,Clicks,Impressions,CTR,Position\nwidget,10,Infinity,2%,5\n'),
    /non-finite/i
  );

  // Clamps CTR to [0, 1] and supports semicolon delimiter fallback
  const semiCsv = [
    'Query;Clicks;Impressions;CTR;Position',
    'european audit;20;100;150%;4,5',
    'negative ctr;0;100;-12%;9,2',
  ].join('\n');
  const rows = parseGscCsv(semiCsv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].query, 'european audit');
  assert.equal(rows[0].ctr, 1);
  assert.equal(rows[0].position, 4.5);
  assert.equal(rows[1].ctr, 0);
  assert.equal(rows[1].position, 9.2);
});

test('H2: --fix is strictly prose-only (.md/.mdx/.txt), protects frontmatter/code/links/URLs/HTML attrs, and preserves case', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-fix-safe-'));
  try {
    // 1. Code/markup files (.tsx, .html) must NEVER be rewritten by --fix
    const tsxPath = path.join(tmp, 'Hero.tsx');
    const tsxSource = 'export function Hero() { return <p>Seamless pivotal work in order to win.</p>; }\n';
    fs.writeFileSync(tsxPath, tsxSource, 'utf8');

    const htmlPath = path.join(tmp, 'page.html');
    const htmlSource = '<html><body><p>Seamless work in order to launch.</p></body></html>\n';
    fs.writeFileSync(htmlPath, htmlSource, 'utf8');

    // 2. Markdown file with frontmatter, fenced code, indented code, inline code, MD link URL, raw URL, HTML attr, and sentence-start tells
    const mdPath = path.join(tmp, 'guide.md');
    const mdSource = [
      '---',
      'title: Seamless pivotal frontmatter stays untouched',
      'slug: delve-into-streamline',
      '---',
      '',
      'Seamless onboarding starts with [our pivotal guide](https://example.com/seamless-delve) and https://example.com/in-order-to/streamline.',
      'In order to test `delve()` safely, inspect <a href="https://example.com/seamless" data-note="pivotal">pivotal</a> copy.',
      '',
      '    const seamless = "indented code stays untouched";',
      '',
      '```ts',
      'const delve = "fenced code stays untouched — seamless";',
      '```',
      '',
    ].join('\n');
    fs.writeFileSync(mdPath, mdSource, 'utf8');

    const report = runQualityGates([tsxPath, htmlPath, mdPath], { fix: true, baseDir: tmp });
    assert.equal(report.filesFixed, 1);

    // Code/HTML files untouched byte-for-byte
    assert.equal(fs.readFileSync(tsxPath, 'utf8'), tsxSource);
    assert.equal(fs.readFileSync(htmlPath, 'utf8'), htmlSource);

    // Direct scrubCopyText on non-prose ext is a no-op
    assert.equal(scrubCopyText(tsxSource, '.tsx'), tsxSource);

    // Markdown prose fixed with capitalization preserved and all protected segments intact
    const fixedMd = fs.readFileSync(mdPath, 'utf8');
    assert.ok(fixedMd.includes('title: Seamless pivotal frontmatter stays untouched'));
    assert.ok(fixedMd.includes('slug: delve-into-streamline'));
    assert.ok(
      fixedMd.includes(
        'Direct onboarding starts with [our critical guide](https://example.com/seamless-delve) and https://example.com/in-order-to/streamline.'
      ),
      `Unexpected fixed line:\n${fixedMd}`
    );
    assert.ok(
      fixedMd.includes(
        'To test `delve()` safely, inspect <a href="https://example.com/seamless" data-note="pivotal">critical</a> copy.'
      ),
      `Unexpected fixed HTML/inline line:\n${fixedMd}`
    );
    assert.ok(fixedMd.includes('    const seamless = "indented code stays untouched";'));
    assert.ok(fixedMd.includes('const delve = "fenced code stays untouched — seamless";'));

    const mdRes = report.results.find((r) => r.file === 'guide.md');
    assert.equal(mdRes?.pass, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('H3/L4: framework-aware discovery handles Next.js App Router, Pages Router, Astro, recursive HTML, and unquoted attrs', () => {
  // 1. Next.js App Router
  const nextApp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-next-app-'));
  try {
    fs.mkdirSync(path.join(nextApp, 'src', 'app', '(marketing)', 'pricing'), { recursive: true });
    fs.mkdirSync(path.join(nextApp, 'src', 'app', 'api', 'health'), { recursive: true });
    fs.mkdirSync(path.join(nextApp, 'src', 'components'), { recursive: true });
    fs.mkdirSync(path.join(nextApp, 'src', 'lib'), { recursive: true });

    fs.writeFileSync(
      path.join(nextApp, 'src', 'app', 'layout.tsx'),
      'export default function Layout({ children }) { return <html><body>{children}</body></html>; }'
    );
    fs.writeFileSync(path.join(nextApp, 'src', 'app', 'loading.tsx'), 'export default function L() { return null; }');
    fs.writeFileSync(path.join(nextApp, 'src', 'app', 'error.tsx'), 'export default function E() { return null; }');
    fs.writeFileSync(path.join(nextApp, 'src', 'app', 'not-found.tsx'), 'export default function N() { return null; }');
    fs.writeFileSync(path.join(nextApp, 'src', 'app', 'api', 'health', 'route.ts'), 'export function GET() {}');
    fs.writeFileSync(path.join(nextApp, 'src', 'components', 'Nav.tsx'), 'export function Nav() { return <nav />; }');
    fs.writeFileSync(path.join(nextApp, 'src', 'lib', 'db.ts'), 'export const db = {};');

    fs.writeFileSync(
      path.join(nextApp, 'src', 'app', 'page.tsx'),
      `export const metadata = {
        title: { default: 'Acme Next.js Home Studio', template: '%s | Acme' },
        description: 'Fast Next.js App Router studio site audited with framework-aware discovery.',
        alternates: { canonical: 'https://example.com/' }
      };
      export default function Page() { return <main><h1>Acme Studio</h1><a href="/pricing">Pricing</a></main>; }`
    );
    fs.writeFileSync(
      path.join(nextApp, 'src', 'app', '(marketing)', 'pricing', 'page.tsx'),
      `export const metadata = {
        title: 'Acme Transparent Pricing Plans',
        description: 'Clear project pricing and timelines for web design and engineering engagements.',
        alternates: { canonical: 'https://example.com/pricing' }
      };
      export default function Pricing() { return <main><h1>Pricing</h1></main>; }`
    );

    const cfg = createStarterConfig();
    const report = runSeoAudit(nextApp, cfg);
    assert.equal(report.pagesScanned, 2);
    const routes = report.pages.map((p) => p.route).sort();
    assert.deepEqual(routes, ['/', '/pricing']);
    const home = report.pages.find((p) => p.route === '/');
    assert.equal(home?.title, 'Acme Next.js Home Studio');
    assert.equal(home?.brokenLocalLinks.length, 0);
  } finally {
    fs.rmSync(nextApp, { recursive: true, force: true });
  }

  // 2. Next.js Pages Router
  const nextPages = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-next-pages-'));
  try {
    fs.mkdirSync(path.join(nextPages, 'pages', 'api'), { recursive: true });
    fs.writeFileSync(path.join(nextPages, 'pages', '_app.tsx'), 'export default function App() {}');
    fs.writeFileSync(path.join(nextPages, 'pages', '_document.tsx'), 'export default function Doc() {}');
    fs.writeFileSync(path.join(nextPages, 'pages', '_error.tsx'), 'export default function Err() {}');
    fs.writeFileSync(path.join(nextPages, 'pages', '404.tsx'), 'export default function NotFound() {}');
    fs.writeFileSync(path.join(nextPages, 'pages', '500.tsx'), 'export default function ServerErr() {}');
    fs.writeFileSync(path.join(nextPages, 'pages', 'api', 'ping.tsx'), 'export default function Ping() {}');
    fs.writeFileSync(
      path.join(nextPages, 'pages', 'index.tsx'),
      'export default function Home() { return <><title>Pages Router Home</title><h1>Home</h1></>; }'
    );
    const report = runSeoAudit(nextPages, createStarterConfig());
    assert.equal(report.pagesScanned, 1);
    assert.equal(report.pages[0].route, '/');
  } finally {
    fs.rmSync(nextPages, { recursive: true, force: true });
  }

  // 3. Astro src/pages/**/*.astro
  const astroDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-astro-'));
  try {
    fs.mkdirSync(path.join(astroDir, 'src', 'pages', 'blog'), { recursive: true });
    fs.mkdirSync(path.join(astroDir, 'src', 'components'), { recursive: true });
    fs.writeFileSync(path.join(astroDir, 'src', 'components', 'Header.astro'), '<header />');
    fs.writeFileSync(
      path.join(astroDir, 'src', 'pages', 'index.astro'),
      `---\nconst title = "Astro Studio Home Page";\n---\n<html><head><title>Astro Studio Home Page</title><meta name=description content="Fast Astro marketing site with static HTML output."><link rel=canonical href=https://example.com/></head><body><h1>Astro Home</h1></body></html>`
    );
    fs.writeFileSync(
      path.join(astroDir, 'src', 'pages', 'blog', 'launch.astro'),
      `<html><head><title>Astro Launch Post Notes</title><meta name=description content="Launch announcement for our static Astro site architecture."><link rel=canonical href=https://example.com/blog/launch></head><body><h1>Launch</h1></body></html>`
    );
    const report = runSeoAudit(astroDir, createStarterConfig());
    assert.equal(report.pagesScanned, 2);
    assert.deepEqual(
      report.pages.map((p) => p.route).sort(),
      ['/', '/blog/launch']
    );
  } finally {
    fs.rmSync(astroDir, { recursive: true, force: true });
  }

  // 4. Recursive HTML discovery + unquoted attributes (L4)
  const staticHtml = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-html-nested-'));
  try {
    fs.mkdirSync(path.join(staticHtml, 'about'), { recursive: true });
    fs.writeFileSync(
      path.join(staticHtml, 'index.html'),
      '<!DOCTYPE html><html><head><title>Nested Static Home</title><meta name=description content=Static-home-description-with-enough-length-for-audit-rules><link rel=canonical href=https://example.com/></head><body><h1>Home</h1><a href=/about>About</a></body></html>'
    );
    fs.writeFileSync(
      path.join(staticHtml, 'about', 'index.html'),
      '<!DOCTYPE html><html><head><title>About Nested Static Site</title><meta name=description content="About page discovered recursively from nested HTML directory."><link rel=canonical href=https://example.com/about></head><body><h1>About</h1></body></html>'
    );
    const report = runSeoAudit(staticHtml, createStarterConfig());
    assert.equal(report.pagesScanned, 2);
    assert.deepEqual(
      report.pages.map((p) => p.route).sort(),
      ['/', '/about']
    );
    const home = report.pages.find((p) => p.route === '/');
    assert.equal(home?.metaDescription, 'Static-home-description-with-enough-length-for-audit-rules');
    assert.equal(home?.canonical, 'https://example.com/');
    assert.equal(home?.brokenLocalLinks.length, 0);
  } finally {
    fs.rmSync(staticHtml, { recursive: true, force: true });
  }
});

test('M2: verifyLiveSite enforces http(s) scheme, blocks metadata IPs, and caps response body at 2 MB', async () => {
  await assert.rejects(() => verifyLiveSite('file:///etc/passwd'), /http:|https:/i);
  await assert.rejects(() => verifyLiveSite('ftp://example.com'), /http:|https:/i);
  await assert.rejects(
    () => verifyLiveSite('http://169.254.169.254/latest/meta-data/'),
    /metadata|link-local/i
  );
  await assert.rejects(() => verifyLiveSite('http://169.254.1.5/'), /metadata|link-local/i);
  await assert.rejects(
    () => verifyLiveSite('http://[::ffff:169.254.169.254]/'),
    /metadata|link-local/i
  );
  await assert.rejects(
    () => verifyLiveSite('http://metadata.google.internal/'),
    /metadata|link-local/i
  );

  // Real local HTTP server streaming > 2 MB body must be aborted cleanly
  const bigChunk = 'A'.repeat(256 * 1024); // 256 KB
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    for (let i = 0; i < 12; i += 1) {
      res.write(bigChunk); // 3 MB total, chunked (no Content-Length)
    }
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    const report = await verifyLiveSite(`http://127.0.0.1:${port}`, { routes: ['/'] });
    assert.equal(report.passed, false);
    assert.equal(report.state, 'BLOCKED');
    assert.ok(report.checks[0].failureReason?.includes('exceeded maximum allowed size'));
  } finally {
    server.close();
  }
});

test('M3/L6: ReDoS timing guard (<250ms on 200KB adversarial input), 512KB/minified skip, and symlink loop safety', () => {
  // 200KB adversarial input targeting headline/tailwind/onClick/comment patterns
  const adversarialDesign = [
    '<!--'.repeat(5_000),
    '<h1 className="a">'.repeat(4_000),
    '<div className="uppercase '.repeat(2_000),
    '<div '.repeat(8_000),
    'what a b c d e f g h '.repeat(2_000),
  ].join('\n');
  assert.ok(adversarialDesign.length >= 200_000);

  const t0 = performance.now();
  scanDesignTells(adversarialDesign, 'adversarial.tsx');
  scanCopyTells(adversarialDesign, 'adversarial.md');
  const elapsedMs = performance.now() - t0;
  assert.ok(
    elapsedMs < 250,
    `Expected ReDoS guard < 250ms on 200KB adversarial input, took ${elapsedMs.toFixed(1)}ms`
  );

  // 512KB skip, minified single-line skip, and symlink loop safety
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-limits-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    // > 512KB file containing copy tells should be skipped
    fs.writeFileSync(
      path.join(tmp, 'src', 'huge.md'),
      `Seamless\n${'x'.repeat(520 * 1024)}`,
      'utf8'
    );
    // Minified single-line file (> 4000 chars/line) should be skipped
    fs.writeFileSync(
      path.join(tmp, 'src', 'minified.html'),
      `<p>Seamless ${'a'.repeat(5000)}</p>`,
      'utf8'
    );
    // Normal small clean file
    fs.writeFileSync(path.join(tmp, 'src', 'clean.md'), '# Clean Note\n\nPlain prose.\n', 'utf8');
    // Symlink loop back to parent + duplicate file symlink
    fs.symlinkSync(path.join(tmp, 'src'), path.join(tmp, 'src', 'loop-dir'));
    fs.symlinkSync(path.join(tmp, 'src', 'clean.md'), path.join(tmp, 'src', 'clean-alias.md'));

    const report = runQualityGates([tmp], { baseDir: tmp });
    assert.equal(report.pass, true);
    assert.equal(report.filesChecked, 1, 'Huge, minified, and duplicate symlink files must be skipped');

    // SEO audit also handles symlink loops cleanly
    const seo = runSeoAudit(tmp, createStarterConfig({ contentDirs: ['src'] }));
    assert.equal(seo.pagesScanned, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M4/M5: dashboard parity with wis gate and crash-proof handling of tampered receipts.jsonl', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-dash-parity-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'public'), { recursive: true });
    fs.mkdirSync(path.join(tmp, '.wis'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'src', 'index.html'),
      '<!DOCTYPE html><html><head><title>Clean Site Home</title><meta name="description" content="Clean studio homepage with valid metadata and markup."><link rel="canonical" href="https://example.com/"></head><body><h1>Clean Site</h1></body></html>',
      'utf8'
    );
    // Put a dirty README.md in rootDir (outside src/ and public/) — both wis gate and wis dashboard must flag it!
    fs.writeFileSync(
      path.join(tmp, 'README.md'),
      '# Demo\n\nThis seamless platform serves as a testament to speed.\n',
      'utf8'
    );

    // Tampered receipts.jsonl with broken JSON, missing fields, and wrong types
    fs.writeFileSync(
      path.join(tmp, '.wis', 'receipts.jsonl'),
      [
        '{not valid json',
        JSON.stringify({ schemaVersion: 1, type: 'wis.lane.result.v1', state: 'PROPOSED' }),
        JSON.stringify({
          schemaVersion: 1,
          type: 'wis.lane.result.v1',
          runId: 'bad-ts',
          laneId: 'verify',
          state: 'CLOSED_VERIFIED',
          summary: 999,
          createdAt: 123456,
        }),
        JSON.stringify({
          schemaVersion: 1,
          type: 'wis.lane.result.v1',
          runId: 'valid-run-1',
          laneId: 'verify',
          siteUrl: 'https://example.com',
          state: 'CLOSED_VERIFIED',
          summary: 'Verified <script>alert(1)</script> cleanly.',
          evidence: { ok: true },
          createdAt: '2026-10-01T12:00:00.000Z',
        }),
      ].join('\n') + '\n',
      'utf8'
    );

    const receipts = readReceipts(path.join(tmp, '.wis', 'receipts.jsonl'));
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].runId, 'valid-run-1');

    // Dashboard CLI parity with wis gate
    const dashOut = path.join(tmp, 'wis-dashboard.html');
    const { stdout: dashStdout } = await execFileAsync(
      process.execPath,
      [BIN, 'dashboard', '--dir', tmp, '--out', dashOut, '--json'],
      { encoding: 'utf8' }
    );
    const dashJson = JSON.parse(dashStdout);
    assert.equal(dashJson.gatePass, false, 'Dashboard must match wis gate failure on root README.md');
    assert.equal(dashJson.receiptsCount, 1);

    const html = fs.readFileSync(dashOut, 'utf8');
    assert.ok(html.includes('Website Intelligence Sentinel'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));

    // Defensive renderDashboardHtml even if caller passes malformed receipt objects directly
    const cfg = createStarterConfig();
    const seo = runSeoAudit(tmp, cfg);
    const aeo = auditAeoSubstrate(tmp, cfg, seo.pages);
    const topics = discoverTopicOpportunities(tmp, cfg, { writeLedger: false, precomputedPages: seo.pages });
    const gates = runQualityGates(getDefaultGateTargets(tmp), { baseDir: tmp });
    const rendered = renderDashboardHtml({
      config: cfg,
      seo,
      aeo,
      topics,
      gates,
      connectors: [],
      receipts: [{ runId: null, laneId: 42, state: 'PROPOSED', summary: undefined, createdAt: 999 }],
      generatedAt: '2026-10-01T12:00:00.000Z',
    });
    assert.ok(rendered.includes('<!DOCTYPE html>'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('L1: wis init --claude appends WIS section to existing CLAUDE.md and ensures .gitignore entries', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-init-append-'));
  try {
    fs.writeFileSync(path.join(tmp, 'CLAUDE.md'), '# Existing Team Rules\n\nKeep PRs small.\n', 'utf8');
    fs.writeFileSync(path.join(tmp, '.gitignore'), 'node_modules/\n', 'utf8');

    const { stdout: firstOut } = await execFileAsync(
      process.execPath,
      [BIN, 'init', '--dir', tmp, '--name', 'Appended Site', '--url', 'https://example.com', '--claude', '--json'],
      { encoding: 'utf8' }
    );
    const first = JSON.parse(firstOut);
    assert.equal(first.ok, true);
    assert.ok(first.updated.some((u) => u.includes('CLAUDE.md')));
    assert.ok(first.updated.some((u) => u.includes('.gitignore')));

    const claudeMd = fs.readFileSync(path.join(tmp, 'CLAUDE.md'), 'utf8');
    assert.ok(claudeMd.includes('# Existing Team Rules'));
    assert.ok(claudeMd.includes('# Website Intelligence Sentinel (WIS)'));

    const gitignore = fs.readFileSync(path.join(tmp, '.gitignore'), 'utf8');
    assert.ok(gitignore.includes('node_modules/'));
    assert.ok(gitignore.includes('.wis/'));
    assert.ok(gitignore.includes('wis-dashboard.html'));

    // Re-running init --claude should be idempotent (no duplicate sections or .gitignore lines)
    const { stdout: secondOut } = await execFileAsync(
      process.execPath,
      [BIN, 'init', '--dir', tmp, '--name', 'Appended Site', '--url', 'https://example.com', '--claude', '--json'],
      { encoding: 'utf8' }
    );
    const second = JSON.parse(secondOut);
    assert.equal(second.created.length, 0);
    assert.equal(second.updated.length, 0);

    const claudeMdAfter = fs.readFileSync(path.join(tmp, 'CLAUDE.md'), 'utf8');
    assert.equal(claudeMdAfter.split('# Website Intelligence Sentinel (WIS)').length - 1, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
