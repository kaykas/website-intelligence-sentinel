import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  DEFAULT_SOFT_404_PATH,
  extractTitle,
  findErrorPageMarkers,
  stripNonVisibleHtmlBlocks,
  verifyLiveSite,
} from '../dist/protocols/verify.js';
import { handleJsonRpcPayload } from '../dist/mcp-server.js';

const execFileAsync = promisify(execFile);
const BIN = path.resolve('bin/wis.mjs');

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function htmlPage(title, canonical) {
  return `<!DOCTYPE html><html><head>
    <title>${title}</title>
    <meta name="description" content="Edge plumbing verification test page.">
    ${canonical ? `<link rel="canonical" href="${canonical}">` : ''}
  </head><body><h1>${title}</h1></body></html>`;
}

test('v0.2.2: verifyLiveSite catches 2-node and 3-node canonical loops and broken canonical targets', async () => {
  let baseUrl = '';
  const { server, url } = await startServer((req, res) => {
    if (req.url === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('User-agent: *\nAllow: /\n');
    }
    if (req.url === '/llms.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('# Edge Test\n\n> Summary.\n');
    }
    // 2-node loop: /a -> /b -> /a
    if (req.url === '/a') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(htmlPage('Page A', `${baseUrl}/b`));
    }
    if (req.url === '/b') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(htmlPage('Page B', `${baseUrl}/a`));
    }
    // 3-node loop: /x -> /y -> /z -> /y
    if (req.url === '/x') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(htmlPage('Page X', `${baseUrl}/y`));
    }
    if (req.url === '/y') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(htmlPage('Page Y', `${baseUrl}/z`));
    }
    if (req.url === '/z') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(htmlPage('Page Z', `${baseUrl}/y`));
    }
    // Redirect loop: /redir-a canonical -> /redir-b, which 301s back to /redir-a
    if (req.url === '/redir-a') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(htmlPage('Redir A', `${baseUrl}/redir-b`));
    }
    if (req.url === '/redir-b') {
      res.writeHead(301, { location: '/redir-a' });
      return res.end();
    }
    // Broken canonical target: /broken -> /does-not-exist (404)
    if (req.url === '/broken') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(htmlPage('Broken Canonical', `${baseUrl}/does-not-exist`));
    }
    // Valid same-origin canonical hop: /alias -> /canonical (self-canonical)
    if (req.url === '/alias') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(htmlPage('Alias Page', `${baseUrl}/canonical`));
    }
    if (req.url === '/canonical') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(htmlPage('Canonical Page', `${baseUrl}/canonical`));
    }
    // Excessive chain (>5 hops): /c0 -> /c1 -> ... -> /c7
    const cm = /^\/c(\d+)$/.exec(req.url ?? '');
    if (cm) {
      const n = Number(cm[1]);
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(htmlPage(`Chain ${n}`, `${baseUrl}/c${n + 1}`));
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    return res.end('Not found');
  });
  baseUrl = url;

  try {
    const loop2 = await verifyLiveSite(url, { routes: ['/a'] });
    assert.equal(loop2.passed, false);
    assert.equal(loop2.state, 'FIXED_UNVERIFIED');
    assert.match(loop2.checks[0].failureReason ?? '', /canonical loop detected/i);

    const loop3 = await verifyLiveSite(url, { routes: ['/x'] });
    assert.equal(loop3.passed, false);
    assert.match(loop3.checks[0].failureReason ?? '', /canonical loop detected/i);

    const redirLoop = await verifyLiveSite(url, { routes: ['/redir-a'] });
    assert.equal(redirLoop.passed, false);
    assert.match(redirLoop.checks[0].failureReason ?? '', /canonical loop via redirect/i);

    const broken = await verifyLiveSite(url, { routes: ['/broken'] });
    assert.equal(broken.passed, false);
    assert.match(broken.checks[0].failureReason ?? '', /canonical target .* returned HTTP 404/i);

    const deepChain = await verifyLiveSite(url, { routes: ['/c0'] });
    assert.equal(deepChain.passed, false);
    assert.match(deepChain.checks[0].failureReason ?? '', /canonical chain exceeded 5 hops/i);

    const validHop = await verifyLiveSite(url, { routes: ['/alias'] });
    assert.equal(validHop.passed, true);
    assert.equal(validHop.state, 'CLOSED_VERIFIED');
    assert.equal(validHop.checks[0].canonicalUrl, `${url}/canonical`);
    assert.deepEqual(validHop.checks[0].canonicalChain, [`${url}/alias`, `${url}/canonical`]);

    // Opt-out via checkCanonicals: false skips following the chain
    const skipped = await verifyLiveSite(url, { routes: ['/a'], checkCanonicals: false });
    assert.equal(skipped.passed, true);
  } finally {
    server.close();
  }
});

test('v0.2.2: verifyLiveSite blocks SSRF canonical hrefs and never fetches cross-origin canonicals', async () => {
  const fetched = [];
  const fetchImpl = async (target) => {
    const u = String(target);
    fetched.push(u);
    if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
    if (u.endsWith('/llms.txt')) return new Response('# Site\n\n> Summary.\n', { status: 200 });
    if (u.endsWith(DEFAULT_SOFT_404_PATH)) return new Response('Not found', { status: 404 });
    if (u.endsWith('/ssrf')) {
      return new Response(htmlPage('SSRF Canonical', 'http://169.254.169.254/latest/meta-data/'), {
        status: 200,
      });
    }
    if (u.endsWith('/preview')) {
      return new Response(htmlPage('Preview Page', 'https://prod.example.org/preview'), {
        status: 200,
      });
    }
    return new Response('Not found', { status: 404 });
  };

  const ssrfReport = await verifyLiveSite('https://preview.example.com', {
    routes: ['/ssrf'],
    fetchImpl,
  });
  assert.equal(ssrfReport.passed, false);
  assert.match(ssrfReport.checks[0].failureReason ?? '', /invalid canonical href|metadata|link-local/i);
  assert.equal(
    fetched.some((u) => u.includes('169.254.169.254')),
    false,
    'metadata IP canonical must never be fetched'
  );

  fetched.length = 0;
  const previewReport = await verifyLiveSite('https://preview.example.com', {
    routes: ['/preview'],
    fetchImpl,
  });
  assert.equal(previewReport.passed, true);
  assert.equal(
    fetched.some((u) => u.includes('prod.example.org')),
    false,
    'cross-origin canonical must not trigger an unsolicited third-party request'
  );
});

test('v0.2.2: synthetic soft-404 probe catches HTTP 200 catch-alls, accepts 404/410, and supports custom path and opt-out', async () => {
  let missingStatus = 200;
  const { server, url } = await startServer((req, res) => {
    if (req.url === '/robots.txt') {
      res.writeHead(200);
      return res.end('User-agent: *\nAllow: /\n');
    }
    if (req.url === '/llms.txt') {
      res.writeHead(200);
      return res.end('# Soft 404 Site\n\n> Summary.\n');
    }
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(htmlPage('Home', `${url}/`));
    }
    res.writeHead(missingStatus, { 'content-type': 'text/html' });
    return res.end('<html><body>Fallback page</body></html>');
  });

  try {
    // 200 on nonexistent path -> soft 404 failure
    const soft404Fail = await verifyLiveSite(url, { routes: ['/'] });
    assert.equal(soft404Fail.passed, false);
    const probeCheck = soft404Fail.checks.find((c) => c.kind === 'soft404');
    assert.ok(probeCheck);
    assert.equal(probeCheck.ok, false);
    assert.equal(probeCheck.httpStatus, 200);
    assert.match(probeCheck.failureReason ?? '', /soft 404/i);

    // 410 Gone is also valid for nonexistent URLs
    missingStatus = 410;
    const goneOk = await verifyLiveSite(url, { routes: ['/'] });
    assert.equal(goneOk.passed, true);
    assert.equal(goneOk.checks.find((c) => c.kind === 'soft404')?.httpStatus, 410);

    // Custom soft404Path and opt-out
    missingStatus = 200;
    const skipped = await verifyLiveSite(url, { routes: ['/'], checkSoft404: false });
    assert.equal(skipped.passed, true);
    assert.equal(skipped.checks.some((c) => c.kind === 'soft404'), false);

    // Invalid soft404Path values fail closed
    await assert.rejects(
      () => verifyLiveSite(url, { routes: ['/'], soft404Path: '../secret' }),
      /Invalid soft404Path/i
    );
    await assert.rejects(
      () => verifyLiveSite(url, { routes: ['/'], soft404Path: '/probe?x=1' }),
      /Invalid soft404Path/i
    );
  } finally {
    server.close();
  }
});

test('v0.2.2: custom --user-agent and MCP wis_verify options are forwarded and validated', async () => {
  const seenUserAgents = [];
  const { server, url } = await startServer((req, res) => {
    seenUserAgents.push({ path: req.url, ua: req.headers['user-agent'] });
    if (req.url === '/robots.txt') {
      res.writeHead(200);
      return res.end('User-agent: *\nAllow: /\n');
    }
    if (req.url === '/llms.txt') {
      res.writeHead(200);
      return res.end('# UA Site\n\n> Summary.\n');
    }
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(htmlPage('Home', `${url}/`));
    }
    res.writeHead(404);
    return res.end('Not found');
  });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-v022-'));
  try {
    const customUa = 'OAI-SearchBot/1.0 (+https://openai.com/searchbot)';
    const { stdout } = await execFileAsync(process.execPath, [
      BIN,
      'verify',
      url,
      '--dir',
      tmp,
      '--no-record',
      '--user-agent',
      customUa,
      '--soft-404-path',
      '/custom-missing-check',
      '--json',
    ]);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.passed, true);
    assert.equal(parsed.state, 'CLOSED_VERIFIED');
    assert.ok(seenUserAgents.length === 4);
    assert.ok(seenUserAgents.every((entry) => entry.ua === customUa));
    assert.ok(seenUserAgents.some((entry) => entry.path === '/custom-missing-check'));

    // Reject control characters in User-Agent (header injection)
    await assert.rejects(
      () => verifyLiveSite(url, { routes: ['/'], userAgent: 'Bot/1.0\r\nX-Injected: yes' }),
      /Invalid user-agent/i
    );

    // MCP wis_verify forwards userAgent and returns isError on invalid userAgent
    seenUserAgents.length = 0;
    const mcpOk = await handleJsonRpcPayload(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'wis_verify',
          arguments: {
            url,
            routes: ['/'],
            userAgent: 'Googlebot/2.1',
            checkSoft404: true,
            checkCanonicals: true,
          },
        },
      },
      { rootDir: tmp }
    );
    assert.equal(mcpOk.result.isError, false);
    assert.ok(seenUserAgents.every((entry) => entry.ua === 'Googlebot/2.1'));

    const mcpBadUa = await handleJsonRpcPayload(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'wis_verify',
          arguments: {
            url,
            userAgent: 'Bad\nUA',
          },
        },
      },
      { rootDir: tmp }
    );
    assert.equal(mcpBadUa.result.isError, true);
    assert.match(mcpBadUa.result.content[0].text, /Invalid user-agent/i);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.2.3: Next.js App Router RSC notFound payloads inside <script> do not trigger false error markers, while visible errors and __next_error__ still fail closed', async () => {
  const nextAppRouterHtml = `<!DOCTYPE html><html lang="en"><head>
    <title>Healthy Next.js App Router Page</title>
    <meta name="description" content="Real production page.">
    <link rel="canonical" href="https://nextjs-demo.example.com/">
  </head><body>
    <h1>Welcome</h1>
    <script>self.__next_f.push([1,"\\"notFound\\":[[\\"$\\",\\"title\\",null,{\\"children\\":\\"404: This page could not be found.\\"}],[\\"$\\",\\"h2\\",null,{\\"children\\":\\"This page could not be found.\\"}]]"])</script>
    <style>/* 500 internal server error comment inside style */</style>
    <template><div>404 Not Found</div></template>
  </body></html>`;

  assert.deepEqual(findErrorPageMarkers(nextAppRouterHtml), []);

  const visible404Html = '<!DOCTYPE html><html><head><title>404</title></head><body><h2>This page could not be found.</h2></body></html>';
  assert.deepEqual(findErrorPageMarkers(visible404Html), ['this page could not be found']);

  const nextErrorBoundaryHtml = '<!DOCTYPE html><html id="__next_error__"><head><title>Error</title></head><body></body></html>';
  assert.deepEqual(findErrorPageMarkers(nextErrorBoundaryHtml), ['__next_error__']);

  // Linear-time guard on 200KB adversarial unclosed <script> input
  const adversarial = '<scriptx>' + 'a'.repeat(200_000) + '<script>unclosed';
  const started = Date.now();
  const stripped = stripNonVisibleHtmlBlocks(adversarial);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 100, `stripNonVisibleHtmlBlocks took ${elapsed}ms`);
  assert.equal(stripped.includes('unclosed'), false);

  const report = await verifyLiveSite('https://nextjs-demo.example.com', {
    routes: ['/'],
    fetchImpl: async (target) => {
      const u = String(target);
      if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
      if (u.endsWith('/llms.txt')) return new Response('# Next Demo\n\n> Summary.\n', { status: 200 });
      if (u.endsWith(DEFAULT_SOFT_404_PATH)) return new Response('Not found', { status: 404 });
      return new Response(nextAppRouterHtml, { status: 200 });
    },
  });
  assert.equal(report.passed, true);
  assert.equal(report.state, 'CLOSED_VERIFIED');
});

test('v0.2.4: --compare-ua diffs browser vs crawler responses and flags WAF blocks, challenge pages, and title divergence', async () => {
  const { server, url } = await startServer((req, res) => {
    const ua = String(req.headers['user-agent'] ?? '');
    if (req.url === '/robots.txt') {
      res.writeHead(200);
      return res.end('User-agent: *\nAllow: /\n');
    }
    if (req.url === '/llms.txt') {
      res.writeHead(200);
      return res.end('# UA Diff Demo\n\n> Summary.\n');
    }
    if (req.url === '/clean') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(htmlPage('Clean Parity', `${url}/clean`));
    }
    if (req.url === '/waf-block') {
      if (/GPTBot/i.test(ua)) {
        res.writeHead(403, { 'content-type': 'text/html' });
        return res.end('<html><head><title>Attention Required! | Cloudflare</title></head><body>Access denied</body></html>');
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(htmlPage('Normal Page', `${url}/waf-block`));
    }
    if (req.url === '/challenge') {
      if (/Googlebot/i.test(ua)) {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end('<html><head><title>Just a moment...</title></head><body>Verify you are human</body></html>');
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(htmlPage('Normal Page', `${url}/challenge`));
    }
    res.writeHead(404);
    return res.end('Not found');
  });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-v024-'));
  try {
    // Clean parity across browser, Googlebot, OAI-SearchBot, GPTBot -> PASS
    const clean = await verifyLiveSite(url, { routes: ['/clean'], compareUserAgents: true });
    assert.equal(clean.passed, true);
    assert.equal(clean.state, 'CLOSED_VERIFIED');
    assert.equal(clean.uaDiffs?.length, 3);
    assert.ok(clean.uaDiffs?.every((d) => !d.diverged));

    // WAF 403 block on GPTBot while browser gets 200 -> FAIL with clear status + challenge diff
    const waf = await verifyLiveSite(url, { routes: ['/waf-block'], compareUserAgents: true });
    assert.equal(waf.passed, false);
    const gptDiff = waf.uaDiffs?.find((d) => d.crawler === 'GPTBot');
    assert.ok(gptDiff?.diverged);
    assert.equal(gptDiff?.browserStatus, 200);
    assert.equal(gptDiff?.crawlerStatus, 403);
    assert.equal(gptDiff?.challengeDetected, true);

    // Soft 200 bot-challenge page served to Googlebot -> FAIL
    const chal = await verifyLiveSite(url, { routes: ['/challenge'], compareUserAgents: ['Googlebot'] });
    assert.equal(chal.passed, false);
    assert.equal(chal.uaDiffs?.[0].challengeDetected, true);
    assert.match(chal.uaDiffs?.[0].reasons.join(' ') ?? '', /bot challenge/i);

    // CLI --compare-ua works end-to-end
    const { stdout } = await execFileAsync(process.execPath, [
      BIN,
      'verify',
      url,
      '--dir',
      tmp,
      '--routes',
      '/clean',
      '--compare-ua',
      '--no-record',
      '--json',
    ]);
    const cliParsed = JSON.parse(stdout);
    assert.equal(cliParsed.passed, true);
    assert.equal(cliParsed.uaDiffs.length, 3);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.2.5: Markdown responses for AI crawlers extract frontmatter/H1 titles and match HTML entity-decoded titles', async () => {
  assert.equal(
    extractTitle('<title>Acme &amp; Co | Platform</title>', 'text/html; charset=utf-8'),
    'Acme & Co | Platform'
  );
  assert.equal(
    extractTitle('---\ntitle: "Acme & Co | Platform"\n---\n# Heading\n', 'text/markdown; charset=utf-8'),
    'Acme & Co | Platform'
  );
  assert.equal(
    extractTitle('# Plain Markdown Title\n\nBody text.', 'text/markdown'),
    'Plain Markdown Title'
  );

  const { server, url } = await startServer((req, res) => {
    const ua = String(req.headers['user-agent'] ?? '');
    if (req.url === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('User-agent: *\nAllow: /\n');
    }
    if (req.url === '/llms.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('# Markdown Site\n\n> Summary.\n');
    }
    if (req.url === '/') {
      if (/GPTBot|OAI-SearchBot/i.test(ua)) {
        res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' });
        return res.end('---\ntitle: "Studio & Co | Spatial Platform"\nurl: "' + url + '/"\n---\n\n# Studio & Co\n');
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(htmlPage('Studio &amp; Co | Spatial Platform', `${url}/`));
    }
    if (req.url === '/h1-only') {
      if (/GPTBot/i.test(ua)) {
        res.writeHead(200, { 'content-type': 'text/markdown' });
        return res.end('# Docs Overview\n\nMarkdown body.\n');
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(htmlPage('Docs Overview', `${url}/h1-only`));
    }
    res.writeHead(404);
    return res.end('Not found');
  });

  try {
    // --compare-ua passes cleanly when AI bots receive text/markdown with frontmatter title matching HTML &amp; title
    const report = await verifyLiveSite(url, { routes: ['/'], compareUserAgents: true });
    assert.equal(report.passed, true);
    assert.equal(report.state, 'CLOSED_VERIFIED');
    const gptDiff = report.uaDiffs?.find((d) => d.crawler === 'GPTBot');
    assert.equal(gptDiff?.diverged, false);
    assert.equal(gptDiff?.browserTitle, 'Studio & Co | Spatial Platform');
    assert.equal(gptDiff?.crawlerTitle, 'Studio & Co | Spatial Platform');

    // H1-only Markdown fallback matches HTML title too
    const h1Report = await verifyLiveSite(url, { routes: ['/h1-only'], compareUserAgents: ['GPTBot'] });
    assert.equal(h1Report.passed, true);

    // Direct page check with --user-agent GPTBot serving Markdown passes without HTML meta/canonical errors
    const mdDirect = await verifyLiveSite(url, {
      routes: ['/'],
      userAgent: 'Mozilla/5.0 (compatible; GPTBot/1.2)',
    });
    assert.equal(mdDirect.passed, true);
    assert.equal(mdDirect.checks[0].title, 'Studio & Co | Spatial Platform');
  } finally {
    server.close();
  }
});

test('v0.2.5: subpath base URLs check robots.txt and llms.txt at the domain root', async () => {
  const seenPaths = [];
  const { server, url } = await startServer((req, res) => {
    seenPaths.push(req.url);
    if (req.url === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('User-agent: *\nAllow: /\n');
    }
    if (req.url === '/llms.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('# Help Center\n\n> Docs.\n');
    }
    if (req.url === '/hc/en-us/' || req.url === '/hc/en-us') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(htmlPage('Help Center', `${url}/hc/en-us/`));
    }
    res.writeHead(404);
    return res.end('Not found');
  });

  try {
    const report = await verifyLiveSite(`${url}/hc/en-us`);
    assert.equal(report.passed, true);
    assert.equal(report.state, 'CLOSED_VERIFIED');
    assert.ok(seenPaths.includes('/robots.txt'));
    assert.ok(seenPaths.includes('/llms.txt'));
    assert.equal(seenPaths.includes('/hc/en-us/robots.txt'), false);
    assert.equal(seenPaths.includes('/hc/en-us/llms.txt'), false);
    assert.equal(report.checks.find((c) => c.kind === 'robots')?.url, `${url}/robots.txt`);
    assert.equal(report.checks.find((c) => c.kind === 'llms')?.url, `${url}/llms.txt`);
  } finally {
    server.close();
  }
});

test('v0.2.5: bot challenge pages report Could not check (inconclusive) instead of plain FAIL', async () => {
  const { server, url } = await startServer((req, res) => {
    if (req.url === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('User-agent: *\nAllow: /\n');
    }
    if (req.url === '/llms.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('# Challenged Site\n\n> Summary.\n');
    }
    // Simulate a Cloudflare/WAF bot challenge blocking automated clients
    res.writeHead(403, {
      'content-type': 'text/html; charset=utf-8',
      'cf-mitigated': 'challenge',
    });
    return res.end('<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Checking your browser before accessing.</body></html>');
  });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-v025-'));
  try {
    const report = await verifyLiveSite(`${url}/hc/en-us`, { compareUserAgents: ['Googlebot'] });
    assert.equal(report.passed, false);
    assert.equal(report.state, 'BLOCKED');

    const pageCheck = report.checks.find((c) => c.kind === 'page');
    assert.equal(pageCheck?.status, 'inconclusive');
    assert.equal(pageCheck?.blockedByBotCheck, true);
    assert.match(pageCheck?.failureReason ?? '', /Could not check/i);
    assert.doesNotMatch(pageCheck?.failureReason ?? '', /missing meta description/i);

    const robotsCheck = report.checks.find((c) => c.kind === 'robots');
    assert.equal(robotsCheck?.ok, true);
    assert.equal(robotsCheck?.status, 'pass');

    const soft404Check = report.checks.find((c) => c.kind === 'soft404');
    assert.equal(soft404Check?.status, 'inconclusive');
    assert.equal(soft404Check?.blockedByBotCheck, true);

    const uaCheck = report.checks.find((c) => c.kind === 'ua-diff');
    assert.equal(uaCheck?.ok, false);
    assert.equal(uaCheck?.status, 'inconclusive');
    assert.equal(uaCheck?.uaDiff?.inconclusive, true);
    assert.match(uaCheck?.failureReason ?? '', /Could not check/i);

    // CLI output labels inconclusive bot-challenge checks as [COULD NOT CHECK]
    let cliOut = '';
    try {
      await execFileAsync(process.execPath, [
        BIN,
        'verify',
        `${url}/hc/en-us`,
        '--dir',
        tmp,
        '--compare-crawlers',
        'Googlebot',
        '--no-record',
      ]);
    } catch (err) {
      cliOut = String(err.stdout ?? '');
    }
    assert.match(cliOut, /WIS Verify \[BLOCKED\]/);
    assert.match(cliOut, /\[COULD NOT CHECK\] \(page\)/);
    assert.match(cliOut, /\[PASS\] \(robots\)/);
    assert.match(cliOut, /\[COULD NOT CHECK\] \(ua-diff\)/);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
