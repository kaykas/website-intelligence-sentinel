import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import {
  AnthropicLlmConnector,
  BingIndexNowConnector,
  ClarityConnector,
  DEFAULT_ANTHROPIC_MODEL,
  FirecrawlConnector,
  MCP_TOOLS,
  WIS_VERSION,
  appendReceipt,
  assertResolvedHostAllowed,
  auditAeoSubstrate,
  buildDynamicRouteMatchers,
  createLaneResult,
  createStarterConfig,
  discoverTopicOpportunities,
  generateLlmsTxt,
  generateSitemapXml,
  handleJsonRpcMessage,
  handleJsonRpcPayload,
  handleMcpToolCall,
  initAeoSubstrate,
  isBlockedIpAddress,
  isPathInsideRoot,
  normalizeVerifyBaseUrl,
  parseClarityTraffic,
  runQualityGates,
  runSeoAudit,
  safeFetchText,
  scanDesignTells,
  scrubCopyText,
  selectIndexablePages,
  startMcpStdioServer,
  updateTopicStatus,
  validateConfig,
  validateVerifyTargetUrl,
  verifyLiveSite,
  writeDashboardHtml,
  writeSitemapXml,
  writeTextFileSafe,
} from '../dist/index.js';

const execFileAsync = promisify(execFile);
const BIN = path.resolve('bin/wis.mjs');

function makeTmp(prefix) {
  // realpath keeps macOS /var -> /private/var aliases out of path comparisons
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', ...options });
}

function page({ title, canonical, body = '', head = '' }) {
  return `<!DOCTYPE html><html><head>
    <title>${title}</title>
    <meta name="description" content="A plain description that is long enough to satisfy the audit length rule.">
    ${canonical ? `<link rel="canonical" href="${canonical}">` : ''}
    ${head}
  </head><body><h1>${title}</h1>${body}</body></html>`;
}

async function runStdioSession(chunks, options = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  let raw = '';
  output.setEncoding('utf8');
  output.on('data', (chunk) => {
    raw += chunk;
  });
  const done = startMcpStdioServer({
    defaultDir: path.resolve('examples/studio-site'),
    input,
    output,
    ...options,
  });
  for (const chunk of chunks) input.write(chunk);
  input.end();
  await done;
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

test('v0.2.1: version is consistent across package.json, package-lock.json, WIS_VERSION, and the changelog', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const lock = JSON.parse(fs.readFileSync('package-lock.json', 'utf8'));
  assert.equal(pkg.version, WIS_VERSION);
  assert.equal(lock.version, WIS_VERSION);
  assert.equal(lock.packages[''].version, WIS_VERSION);
  assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0, 'zero runtime dependencies');
  assert.ok(fs.readFileSync('CHANGELOG.md', 'utf8').includes(`## [${WIS_VERSION}]`));
});

test('v0.2.1: SSRF screen blocks trailing-dot hosts, IPv6 metadata forms, embedded IPv4, and URL credentials', () => {
  const blocked = [
    'http://metadata.google.internal./computeMetadata/v1/',
    'http://METADATA.GOOG./',
    'http://instance-data/latest/meta-data/',
    'http://[fd00:ec2::254]/latest/meta-data/',
    'http://[fd20:ce::254]/',
    'http://[fe80::1]/',
    'http://[fe90::1]/',
    'http://[febf::1]/',
    'http://[::]/',
    'http://[::ffff:169.254.169.254]/',
    'http://[::169.254.169.254]/',
    'http://[64:ff9b::a9fe:a9fe]/',
    'http://2852039166/',
    'http://0xA9FEA9FE/',
    'http://168.63.129.16/',
    'http://192.0.0.192/',
    'http://0.1.2.3/',
  ];
  for (const url of blocked) {
    assert.throws(() => validateVerifyTargetUrl(url), /Blocked verification URL/, `expected block: ${url}`);
  }

  // Loopback, private ranges, and ordinary hosts stay reachable for local and preview verification
  for (const url of [
    'http://127.0.0.1:3000/',
    'http://localhost:4321/',
    'http://[::1]:8080/',
    'http://10.0.0.5/',
    'http://192.168.1.20/',
    'https://example.com./',
    'http://[2001:db8::1]/',
    'http://[fec0::1]/',
  ]) {
    assert.doesNotThrow(() => validateVerifyTargetUrl(url), `expected allow: ${url}`);
  }

  assert.throws(
    () => validateVerifyTargetUrl('https://deploy:hunter2@staging.example.com/'),
    (err) => {
      assert.match(err.message, /embedded credentials/);
      assert.equal(err.message.includes('hunter2'), false, 'never echo the password');
      return true;
    }
  );

  assert.equal(isBlockedIpAddress('169.254.170.2'), true);
  assert.equal(isBlockedIpAddress('fe80::abcd'), true);
  assert.equal(isBlockedIpAddress('::ffff:a9fe:a9fe'), true);
  assert.equal(isBlockedIpAddress('93.184.216.34'), false);
  assert.equal(isBlockedIpAddress('::1'), false);
  assert.equal(isBlockedIpAddress('not-an-ip'), false);
});

test('v0.2.1: DNS answers are screened before every hop so rebinding hosts never receive a request', async () => {
  const requested = [];
  const fetchImpl = async (url) => {
    requested.push(String(url));
    if (String(url).startsWith('https://safe.example.com')) {
      return new Response('', { status: 302, headers: { location: 'https://rebind.example.net/steal' } });
    }
    return new Response('ok', { status: 200 });
  };
  const lookupImpl = async (hostname) => {
    if (hostname === 'rebind.example.net') {
      return [{ address: '93.184.216.34' }, { address: '169.254.169.254' }];
    }
    if (hostname === 'unresolvable.example.net') throw new Error('ENOTFOUND');
    return [{ address: '93.184.216.34' }];
  };

  await assert.rejects(
    () => safeFetchText('https://safe.example.com/', { fetchImpl, lookupImpl }),
    /resolves to a link-local or cloud metadata IP address/
  );
  assert.deepEqual(requested, ['https://safe.example.com/'], 'the rebinding hop is never fetched');

  // Direct hit on a rebinding host is stopped before any request
  requested.length = 0;
  await assert.rejects(
    () => safeFetchText('https://rebind.example.net/', { fetchImpl, lookupImpl }),
    /Blocked verification URL/
  );
  assert.equal(requested.length, 0);

  // Lookup failures are left to fetch, and IP literals skip the resolver entirely
  await assert.doesNotReject(() => assertResolvedHostAllowed('unresolvable.example.net', lookupImpl));
  await assert.doesNotReject(() =>
    assertResolvedHostAllowed('127.0.0.1', async () => {
      throw new Error('resolver must not run for IP literals');
    })
  );

  // verifyLiveSite threads the resolver through and reports the block per check
  const report = await verifyLiveSite('https://rebind.example.net', {
    routes: ['/'],
    fetchImpl,
    lookupImpl,
  });
  assert.equal(report.state, 'BLOCKED');
  assert.ok(report.checks.every((c) => /Blocked verification URL/.test(c.failureReason)));
});

test('v0.2.1: verify base URL keeps its sub-path, rejects query strings, drops fragments, and reports timeouts plainly', async () => {
  assert.equal(normalizeVerifyBaseUrl('https://example.com/'), 'https://example.com');
  assert.equal(normalizeVerifyBaseUrl(' https://example.com/preview/#top '), 'https://example.com/preview');
  assert.throws(() => normalizeVerifyBaseUrl('https://example.com/?token=abc'), /remove the query string/);

  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    return new Response('nope', { status: 404 });
  };
  const report = await verifyLiveSite('https://example.com/preview/#frag', {
    routes: ['/', 'about'],
    fetchImpl,
  });
  assert.deepEqual(urls, [
    'https://example.com/preview/',
    'https://example.com/preview/about',
    'https://example.com/preview/robots.txt',
    'https://example.com/preview/llms.txt',
    'https://example.com/preview/__wis-soft-404-probe-nonexistent',
  ]);
  assert.equal(report.siteUrl, 'https://example.com/preview');

  await assert.rejects(() => verifyLiveSite('https://example.com/?secret=1'), /query string/);

  // A stalled server yields an explicit timeout message rather than a bare abort error
  const stalled = http.createServer(() => {});
  await new Promise((resolve) => stalled.listen(0, '127.0.0.1', resolve));
  try {
    await assert.rejects(
      () => safeFetchText(`http://127.0.0.1:${stalled.address().port}/`, { timeoutMs: 150 }),
      /Request timed out after 150 ms\./
    );
  } finally {
    stalled.closeAllConnections?.();
    stalled.close();
  }

  // Connection failures surface the underlying socket error code
  const closed = http.createServer(() => {});
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const deadPort = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));
  await assert.rejects(
    () => safeFetchText(`http://127.0.0.1:${deadPort}/`),
    /ECONNREFUSED/
  );
});

test('v0.2.1: MCP server survives non-object JSON, answers batches, and rejects malformed envelopes without crashing', async () => {
  const replies = await runStdioSession([
    'null\n',
    '42\n',
    '"text"\n',
    '{"jsonrpc":"2.0","id":2,"method":"ping"}\n',
    '[{"jsonrpc":"2.0","id":3,"method":"ping"},{"jsonrpc":"2.0","method":"notifications/initialized"},{"jsonrpc":"2.0","id":4,"method":"nope"}]\n',
    '[]\n',
    '{"jsonrpc":"2.0","id":5}\n',
    '{"jsonrpc":"2.0","id":{"nested":true},"method":"ping"}\n',
    '{"jsonrpc":"2.0","id":6,"result":{}}\n',
    '{"jsonrpc":"2.0","id":7,"method":"ping"}\n',
  ]);

  // 10 inputs: the client response (id 6) is owed no reply, everything else gets exactly one
  assert.equal(replies.length, 9);
  for (const idx of [0, 1, 2]) {
    assert.equal(replies[idx].id, null);
    assert.equal(replies[idx].error.code, -32600);
  }
  assert.deepEqual(replies[3], { jsonrpc: '2.0', id: 2, result: {} });
  assert.ok(Array.isArray(replies[4]), 'a batch request gets one batch array reply');
  assert.deepEqual(
    replies[4].map((r) => [r.id, r.error?.code ?? 'ok']),
    [
      [3, 'ok'],
      [4, -32601],
    ]
  );
  assert.equal(replies[5].error.code, -32600, 'empty batch is an invalid request');
  assert.deepEqual([replies[6].id, replies[6].error.code], [5, -32600]);
  assert.deepEqual([replies[7].id, replies[7].error.code], [null, -32600]);
  assert.deepEqual(replies[8], { jsonrpc: '2.0', id: 7, result: {} }, 'still serving after every bad message');
});

test('v0.2.1: MCP stdio keeps serving after a stray response and drops the tail of an oversized line', async () => {
  const afterResponse = await runStdioSession([
    '{"jsonrpc":"2.0","id":6,"result":{}}\n',
    '{"jsonrpc":"2.0","id":7,"method":"ping"}\n',
  ]);
  assert.deepEqual(afterResponse, [{ jsonrpc: '2.0', id: 7, result: {} }]);

  // An oversized newline-delimited message arrives in pieces; its tail must not be parsed as a new message
  const hugeTail = `${'x'.repeat(300)}","id":99,"method":"ping"}`;
  const replies = await runStdioSession(
    [
      `{"jsonrpc":"2.0","id":1,"method":"ping","params":{"pad":"${'x'.repeat(600)}`,
      `${hugeTail}\n`,
      '{"jsonrpc":"2.0","id":2,"method":"ping"}\n',
    ],
    { maxMessageBytes: 512 }
  );
  assert.equal(replies.length, 2);
  assert.equal(replies[0].error.code, -32600);
  assert.match(replies[0].error.message, /exceeds 512 bytes/);
  assert.deepEqual(replies[1], { jsonrpc: '2.0', id: 2, result: {} });
});

test('v0.2.1: MCP negotiates protocol versions, annotates tools, and returns tool failures as isError results', async () => {
  const init = (protocolVersion) =>
    handleJsonRpcMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion } });

  assert.equal((await init('2024-11-05')).result.protocolVersion, '2024-11-05');
  assert.equal((await init('2025-03-26')).result.protocolVersion, '2025-03-26');
  assert.equal((await init('2025-06-18')).result.protocolVersion, '2025-06-18');
  assert.equal((await init('2099-01-01')).result.protocolVersion, '2025-06-18');
  assert.equal((await init(undefined)).result.protocolVersion, '2025-06-18');
  assert.equal((await init('2024-11-05')).result.serverInfo.version, WIS_VERSION);

  for (const tool of MCP_TOOLS) {
    assert.equal(typeof tool.annotations?.readOnlyHint, 'boolean', `${tool.name} declares readOnlyHint`);
  }
  const byName = Object.fromEntries(MCP_TOOLS.map((t) => [t.name, t.annotations]));
  assert.equal(byName.wis_audit.readOnlyHint, true);
  assert.equal(byName.wis_aeo_check.readOnlyHint, true);
  assert.equal(byName.wis_gate.readOnlyHint, false);
  assert.equal(byName.wis_verify.openWorldHint, true);

  const tmp = makeTmp('wis-mcp-021-');
  try {
    fs.cpSync(path.resolve('examples/studio-site'), tmp, { recursive: true });
    const opts = { defaultDir: tmp };

    // Unknown tool: JSON-RPC protocol error, per the MCP tools spec
    const unknown = await handleJsonRpcMessage(
      { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'wis_missing', arguments: {} } },
      opts
    );
    assert.equal(unknown.error.code, -32602);
    await assert.rejects(() => handleMcpToolCall('wis_missing', {}, opts), /Unknown tool/);

    // Failure inside a known tool: readable isError result, not a transport-level -32603
    const missingCsv = await handleJsonRpcMessage(
      {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'wis_topics', arguments: { gscCsvPath: 'no-such-export.csv' } },
      },
      opts
    );
    assert.equal(missingCsv.error, undefined);
    assert.equal(missingCsv.result.isError, true);
    assert.match(missingCsv.result.content[0].text, /ENOENT|no such file/i);

    for (const badLimit of [0, -3, 2.5, '3']) {
      const res = await handleMcpToolCall('wis_topics', { limit: badLimit }, opts);
      assert.equal(res.isError, true, `limit ${JSON.stringify(badLimit)} is rejected`);
      assert.match(res.content[0].text, /positive integer/);
    }

    const badSlug = await handleMcpToolCall('wis_topics', { markPublished: ['Not A Slug!'] }, opts);
    assert.equal(badSlug.isError, true);
    assert.match(badSlug.content[0].text, /Invalid topic slug/);

    // outPath must be an HTML file so a wrong argument cannot replace project files
    const before = fs.readFileSync(path.join(tmp, 'wis.config.json'), 'utf8');
    const clobber = await handleMcpToolCall('wis_dashboard', { outPath: 'wis.config.json' }, opts);
    assert.equal(clobber.isError, true);
    assert.match(clobber.content[0].text, /outPath must end in \.html/);
    assert.equal(fs.readFileSync(path.join(tmp, 'wis.config.json'), 'utf8'), before);

    const ok = await handleMcpToolCall('wis_dashboard', { outPath: 'reports/health.html' }, opts);
    assert.notEqual(ok.isError, true);
    assert.equal(fs.existsSync(path.join(tmp, 'reports', 'health.html')), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // handleJsonRpcPayload mirrors the stdio dispatcher for programmatic hosts
  assert.equal((await handleJsonRpcPayload(null)).error.code, -32600);
  assert.equal(await handleJsonRpcPayload([{ jsonrpc: '2.0', method: 'notifications/initialized' }]), null);
});

test('v0.2.1: wis gate --staged fails closed inside a repository subdirectory and on non-ASCII file names', () => {
  const tmp = makeTmp('wis-staged-021-');
  try {
    execFileSync('git', ['init', '-q'], { cwd: tmp });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmp });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: tmp });

    const dirty = '# Draft\n\nThis serves as a testament to seamless work.\n';
    fs.mkdirSync(path.join(tmp, 'apps', 'site'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'apps', 'other'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'apps', 'site', 'dirty.md'), dirty, 'utf8');
    fs.writeFileSync(path.join(tmp, 'apps', 'other', 'elsewhere.md'), dirty, 'utf8');
    fs.writeFileSync(path.join(tmp, 'caf\u00e9 "notes".md'), dirty, 'utf8');
    execFileSync('git', ['add', '-A'], { cwd: tmp });

    // Site root is a subdirectory of the repository: only its staged files are gated, and they do fail
    const sub = runCli(['gate', '--dir', path.join(tmp, 'apps', 'site'), '--staged', '--json']);
    assert.equal(sub.status, 1, 'staged tells inside a sub-directory site must block the commit');
    const subReport = JSON.parse(sub.stdout);
    assert.deepEqual(subReport.results.map((r) => r.file), ['dirty.md']);

    // Repository root: the quoted non-ASCII file name is still checked
    const root = runCli(['gate', '--dir', tmp, '--staged', '--json']);
    assert.equal(root.status, 1);
    const rootFiles = JSON.parse(root.stdout).results.map((r) => r.file).sort();
    assert.deepEqual(rootFiles, ['apps/other/elsewhere.md', 'apps/site/dirty.md', 'caf\u00e9 "notes".md']);

    // Outside any repository the staged gate errors instead of passing
    const noRepo = makeTmp('wis-staged-norepo-');
    try {
      const res = runCli(['gate', '--dir', noRepo, '--staged'], {
        env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(noRepo) },
      });
      assert.equal(res.status, 1);
      assert.match(res.stderr, /requires a Git repository/);
    } finally {
      fs.rmSync(noRepo, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.2.1: --fix preserves CRLF line endings and Markdown hard breaks, and never writes through symlinks', () => {
  const crlf = [
    'First line with a hard break  ',
    'This is a seamless rollout.',
    '```js',
    'const keep = "seamless";  ',
    '```',
    'Untouched trailing spaces stay  ',
    '',
  ].join('\r\n');
  const fixed = scrubCopyText(crlf, '.md');
  assert.equal(
    fixed,
    [
      'First line with a hard break  ',
      'This is a direct rollout.',
      '```js',
      'const keep = "seamless";  ',
      '```',
      'Untouched trailing spaces stay  ',
      '',
    ].join('\r\n')
  );
  assert.equal(scrubCopyText('We delve into detail  \nNext line\n', '.md'), 'We examine detail  \nNext line\n');
  assert.equal(scrubCopyText('Nothing to change here  \n', '.md'), 'Nothing to change here  \n');

  const tmp = makeTmp('wis-fix-symlink-');
  const outsideDir = makeTmp('wis-fix-outside-');
  try {
    const outsideFile = path.join(outsideDir, 'private-notes.md');
    const outsideSource = 'This is a seamless private note.\n';
    fs.writeFileSync(outsideFile, outsideSource, 'utf8');
    fs.mkdirSync(path.join(outsideDir, 'docs'));
    fs.writeFileSync(path.join(outsideDir, 'docs', 'deep.md'), outsideSource, 'utf8');

    fs.writeFileSync(path.join(tmp, 'local.md'), 'This is a seamless local note.\n', 'utf8');
    fs.symlinkSync(outsideFile, path.join(tmp, 'linked.md'));
    fs.symlinkSync(path.join(outsideDir, 'docs'), path.join(tmp, 'linked-docs'));

    // CLI-style run: symlinked files are still reported, but only the real local file is rewritten
    const report = runQualityGates([tmp], { fix: true, baseDir: tmp });
    assert.equal(report.filesFixed, 1);
    assert.equal(fs.readFileSync(path.join(tmp, 'local.md'), 'utf8'), 'This is a direct local note.\n');
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), outsideSource);
    assert.equal(fs.readFileSync(path.join(outsideDir, 'docs', 'deep.md'), 'utf8'), outsideSource);
    assert.equal(report.pass, false, 'unfixed symlinked findings keep the gate closed');

    // MCP-style run: containRoot skips anything that resolves outside the project entirely
    const contained = runQualityGates([tmp], { baseDir: tmp, containRoot: tmp });
    assert.deepEqual(contained.results.map((r) => r.file), ['local.md']);
    assert.equal(contained.pass, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('v0.2.1: generated files, ledgers, receipts, and dashboards refuse symlinked targets that leave the project', async () => {
  const tmp = makeTmp('wis-symlink-write-');
  const outsideDir = makeTmp('wis-symlink-target-');
  try {
    const cfg = createStarterConfig({
      siteName: 'Symlink Studio',
      siteUrl: 'https://example.com',
      description: 'First line\nINJECTED_SECOND_LINE',
    });

    // 1. Dangling symlink at public/llms.txt pointing at a file that does not exist yet
    const danglingTarget = path.join(outsideDir, 'created-by-escape.txt');
    fs.mkdirSync(path.join(tmp, 'public'));
    fs.symlinkSync(danglingTarget, path.join(tmp, 'public', 'llms.txt'));
    assert.equal(isPathInsideRoot(tmp, path.join(tmp, 'public', 'llms.txt')), false);
    assert.throws(() => initAeoSubstrate(tmp, cfg, {}), /Refusing to write through symbolic link: public\/llms\.txt/);
    assert.equal(fs.existsSync(danglingTarget), false, 'nothing is created outside the project');
    assert.equal(
      fs.existsSync(path.join(tmp, 'public', 'robots.txt')),
      false,
      'targets are validated before any file is written'
    );
    assert.throws(() => initAeoSubstrate(tmp, cfg, { dryRun: true }), /symbolic link/);
    fs.rmSync(path.join(tmp, 'public', 'llms.txt'));

    // 2. Live symlink at public/sitemap.xml with --force
    const liveTarget = path.join(outsideDir, 'important.txt');
    fs.writeFileSync(liveTarget, 'ORIGINAL\n', 'utf8');
    fs.symlinkSync(liveTarget, path.join(tmp, 'public', 'sitemap.xml'));
    assert.throws(() => writeSitemapXml(tmp, cfg, { force: true }), /symbolic link/);
    assert.equal(writeSitemapXml(tmp, cfg, {}).written, false, 'an existing target is still skipped without --force');
    assert.equal(fs.readFileSync(liveTarget, 'utf8'), 'ORIGINAL\n');
    fs.rmSync(path.join(tmp, 'public', 'sitemap.xml'));

    // 3. Topic ledger and receipt ledger symlinks
    fs.mkdirSync(path.join(tmp, '.wis'));
    fs.symlinkSync(liveTarget, path.join(tmp, '.wis', 'topics-ledger.json'));
    assert.throws(() => discoverTopicOpportunities(tmp, cfg, {}), /symbolic link/);
    fs.symlinkSync(liveTarget, path.join(tmp, '.wis', 'receipts.jsonl'));
    const receipt = createLaneResult({
      laneId: 'audit',
      siteUrl: cfg.siteUrl,
      state: 'PROPOSED',
      summary: 'Symlink probe.',
      evidence: {},
    });
    assert.throws(() => appendReceipt(path.join(tmp, '.wis', 'receipts.jsonl'), receipt), /symbolic link/);
    assert.equal(fs.readFileSync(liveTarget, 'utf8'), 'ORIGINAL\n');

    // 4. Dashboard output path that is a symlink
    fs.symlinkSync(liveTarget, path.join(tmp, 'wis-dashboard.html'));
    const res = await handleMcpToolCall('wis_dashboard', {}, { defaultDir: tmp });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /symbolic link|Access denied/);
    assert.throws(() => writeDashboardHtml(path.join(tmp, 'wis-dashboard.html'), {}), /symbolic link/);
    assert.equal(fs.readFileSync(liveTarget, 'utf8'), 'ORIGINAL\n');

    // 5. Parent-directory symlink plus rootDir containment, and the plain happy path with append
    fs.symlinkSync(outsideDir, path.join(tmp, 'linked-out'));
    assert.throws(
      () => writeTextFileSafe(path.join(tmp, 'linked-out', 'x.txt'), 'x', { rootDir: tmp }),
      /inside the project root/
    );
    const okFile = path.join(tmp, 'nested', 'deep', 'ok.txt');
    writeTextFileSafe(okFile, 'one\n', { rootDir: tmp });
    writeTextFileSafe(okFile, 'two\n', { rootDir: tmp, append: true });
    assert.equal(fs.readFileSync(okFile, 'utf8'), 'one\ntwo\n');
    assert.throws(() => writeTextFileSafe(path.join(tmp, 'nested'), 'x'), /not a regular file/);

    // 6. llms.txt keeps a multi-line description on one blockquote line
    const llms = generateLlmsTxt(cfg, []);
    assert.ok(llms.includes('> First line INJECTED_SECOND_LINE'));
    assert.equal(/^INJECTED_SECOND_LINE/m.test(llms), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('v0.2.1: in-project symlinks are honored for project files while escaping links and config symlinks are refused', async () => {
  const tmp = makeTmp('wis-symlink-inside-');
  const outsideDir = makeTmp('wis-symlink-inside-out-');
  try {
    // A common setup: CLAUDE.md is a symlink to AGENTS.md in the same repository
    fs.writeFileSync(path.join(tmp, 'AGENTS.md'), '# Team Agent Notes\n\nKeep commits small.\n', 'utf8');
    fs.symlinkSync('AGENTS.md', path.join(tmp, 'CLAUDE.md'));
    const init = runCli(['init', '--dir', tmp, '--name', 'Link Studio', '--url', 'https://example.com', '--claude']);
    assert.equal(init.status, 0, init.stderr);
    assert.equal(fs.lstatSync(path.join(tmp, 'CLAUDE.md')).isSymbolicLink(), true, 'the link itself is preserved');
    const agents = fs.readFileSync(path.join(tmp, 'AGENTS.md'), 'utf8');
    assert.ok(agents.startsWith('# Team Agent Notes'));
    assert.ok(agents.includes('Website Intelligence Sentinel (WIS)'), 'WIS section lands in the real file');

    // public/llms.txt -> ../docs/llms.txt stays inside the project, so --force may refresh it
    fs.mkdirSync(path.join(tmp, 'docs'));
    fs.mkdirSync(path.join(tmp, 'public'));
    fs.writeFileSync(path.join(tmp, 'docs', 'llms.txt'), 'stale\n', 'utf8');
    fs.symlinkSync(path.join('..', 'docs', 'llms.txt'), path.join(tmp, 'public', 'llms.txt'));
    const cfg = createStarterConfig({ siteName: 'Link Studio', siteUrl: 'https://example.com' });
    const res = initAeoSubstrate(tmp, cfg, { force: true });
    assert.ok(res.written.includes(path.join('public', 'llms.txt')));
    assert.ok(fs.readFileSync(path.join(tmp, 'docs', 'llms.txt'), 'utf8').startsWith('# Link Studio'));
    assert.equal(fs.lstatSync(path.join(tmp, 'public', 'llms.txt')).isSymbolicLink(), true);

    // The same option still refuses a link that leaves the root
    const outsideFile = path.join(outsideDir, 'outside.txt');
    fs.writeFileSync(outsideFile, 'ORIGINAL\n', 'utf8');
    fs.symlinkSync(outsideFile, path.join(tmp, 'escape.txt'));
    assert.throws(
      () => writeTextFileSafe(path.join(tmp, 'escape.txt'), 'x', { rootDir: tmp, followSymlinksInsideRoot: true }),
      /symbolic link/
    );
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'ORIGINAL\n');

    // Gate: when a file is reachable both directly and through an alias, --fix applies to the real file
    const aliasDir = path.join(tmp, 'notes');
    fs.mkdirSync(aliasDir);
    fs.writeFileSync(path.join(aliasDir, 'z-real.md'), 'A seamless note.\n', 'utf8');
    fs.symlinkSync('z-real.md', path.join(aliasDir, 'a-alias.md'));
    const gate = runQualityGates([aliasDir], { fix: true, baseDir: aliasDir });
    assert.equal(gate.filesChecked, 1);
    assert.equal(gate.filesFixed, 1);
    assert.equal(fs.readFileSync(path.join(aliasDir, 'z-real.md'), 'utf8'), 'A direct note.\n');

    // A wis.config.json that is a symlink to a file outside the project is rejected without echoing its content
    const sandbox = path.join(tmp, 'sandbox');
    fs.mkdirSync(sandbox);
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'TOPSECRET_TOKEN_VALUE\n', 'utf8');
    fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(sandbox, 'wis.config.json'));
    const audit = await handleMcpToolCall('wis_audit', { dir: 'sandbox' }, { defaultDir: tmp });
    assert.equal(audit.isError, true);
    assert.match(audit.content[0].text, /must not be a symbolic link/);
    assert.equal(audit.content[0].text.includes('TOPSECRET'), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('v0.2.1: SEO audit and MCP tools never read content reached through symlinks that leave the project', async () => {
  const tmp = makeTmp('wis-symlink-read-');
  const outsideDir = makeTmp('wis-symlink-read-out-');
  try {
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'src', 'index.html'),
      page({ title: 'Contained Studio Home Page', canonical: 'https://example.com/' }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(outsideDir, 'secret.html'),
      page({ title: 'OUTSIDE_PRIVATE_TITLE seamless', canonical: 'https://example.com/secret' }),
      'utf8'
    );
    fs.symlinkSync(outsideDir, path.join(tmp, 'src', 'vault'));
    fs.symlinkSync(path.join(outsideDir, 'secret.html'), path.join(tmp, 'src', 'alias.html'));

    const cfg = createStarterConfig({ siteUrl: 'https://example.com', contentDirs: ['src'] });
    const seo = runSeoAudit(tmp, cfg);
    assert.deepEqual(seo.pages.map((p) => p.route), ['/']);
    assert.equal(JSON.stringify(seo).includes('OUTSIDE_PRIVATE_TITLE'), false);

    const audit = await handleMcpToolCall('wis_audit', {}, { defaultDir: tmp });
    assert.equal(audit.content[0].text.includes('OUTSIDE_PRIVATE_TITLE'), false);
    const gate = await handleMcpToolCall('wis_gate', {}, { defaultDir: tmp });
    assert.equal(gate.content[0].text.includes('OUTSIDE_PRIVATE_TITLE'), false);
    assert.equal(JSON.parse(gate.content[0].text).pass, true);

    const dash = await handleMcpToolCall('wis_dashboard', {}, { defaultDir: tmp });
    assert.notEqual(dash.isError, true);
    assert.equal(JSON.parse(dash.content[0].text).gatePass, true, 'the outside copy tell never reaches the gate');
    assert.equal(
      fs.readFileSync(path.join(tmp, 'wis-dashboard.html'), 'utf8').includes('OUTSIDE_PRIVATE_TITLE'),
      false
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('v0.2.1: sitemap and llms.txt leave out dynamic templates, noindex pages, and cross-origin canonicals, and escape URLs', () => {
  const tmp = makeTmp('wis-sitemap-021-');
  try {
    const appDir = path.join(tmp, 'src', 'app');
    const nextPage = (title, canonical, extra = '') =>
      `export const metadata = { title: '${title}', description: 'A plain description that is long enough for the audit length rule.', alternates: { canonical: '${canonical}' }${extra} };\nexport default function Page() { return <main><h1>${title}</h1><a href="/blog/launch-notes">Post</a><a href="/docs/guides/setup">Docs</a><a href="/missing/page">Missing</a></main>; }\n`;

    fs.mkdirSync(path.join(appDir, 'blog', '[slug]'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'docs', '[...path]'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'drafts'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'partner'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'caf\u00e9 menu'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'page.tsx'), nextPage('Dynamic Studio Home Page', 'https://example.com/'));
    fs.writeFileSync(path.join(appDir, 'blog', '[slug]', 'page.tsx'), nextPage('Blog Post Template Page', '/blog'));
    fs.writeFileSync(path.join(appDir, 'docs', '[...path]', 'page.tsx'), nextPage('Docs Catch All Template', '/docs'));
    fs.writeFileSync(
      path.join(appDir, 'drafts', 'page.tsx'),
      nextPage('Private Drafts Listing Page', 'https://example.com/drafts', ', robots: { index: false, follow: false }')
    );
    fs.writeFileSync(
      path.join(appDir, 'partner', 'page.tsx'),
      nextPage('Syndicated Partner Article', 'https://partner.example.org/original')
    );
    fs.writeFileSync(
      path.join(appDir, 'caf\u00e9 menu', 'page.tsx'),
      nextPage('Seasonal Menu For The Studio', '/menu')
    );

    const cfg = createStarterConfig({
      siteName: 'Dynamic Studio',
      siteUrl: 'https://example.com',
      routes: ['/', '/blog/[slug]', '/pricing & plans'],
    });
    const seo = runSeoAudit(tmp, cfg);

    // Links into dynamic routes resolve; a truly missing route is still reported
    const broken = seo.findings.filter((f) => f.code === 'broken_local_link').map((f) => f.message);
    assert.ok(broken.length > 0);
    assert.ok(broken.every((m) => m.includes('/missing/page')), `unexpected broken links: ${broken.join(' | ')}`);

    const mismatch = seo.findings.filter((f) => f.code === 'canonical_origin_mismatch');
    assert.equal(mismatch.length, 1, 'one aggregated cross-origin canonical warning');
    assert.equal(seo.pages.find((p) => p.route === '/drafts').noindex, true);

    const selection = selectIndexablePages(cfg, seo.pages);
    assert.deepEqual(
      selection.excluded.map((e) => `${e.route}:${e.reason}`).sort(),
      [
        '/blog/[slug]:dynamic-route',
        '/docs/[...path]:dynamic-route',
        '/drafts:noindex',
        '/partner:cross-origin-canonical',
      ]
    );

    const xml = generateSitemapXml(cfg, seo.pages);
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    assert.deepEqual(locs, [
      'https://example.com/',
      'https://example.com/caf%C3%A9%20menu',
      'https://example.com/pricing%20&amp;%20plans',
    ]);

    const llms = generateLlmsTxt(cfg, seo.pages);
    assert.equal(llms.includes('[slug]'), false);
    assert.equal(llms.includes('partner.example.org'), false);
    assert.equal(llms.includes('/drafts'), false);
    assert.ok(llms.includes('(https://example.com/caf%C3%A9%20menu)'));

    const written = writeSitemapXml(tmp, cfg, { dryRun: true });
    assert.equal(written.urlCount, 3);
    assert.equal(written.excluded.length, 4);

    // Matchers work per path segment, so hostile route shapes cannot cause runaway backtracking
    const matchers = buildDynamicRouteMatchers([
      '/blog/[slug]',
      '/[[lang]]/about',
      '/files/[...rest]',
      '/shop/item-[id]',
      '/archive/[year]-[month]',
      '/deep/[...a]/[...b]/[...c]/[...d]/[...e]/[...f]/end',
      `/wide/${'[x]'.repeat(60)}-z`,
    ]);
    const matches = (href) => matchers.some((matcher) => matcher(href));
    assert.equal(matches('/blog/hello'), true);
    assert.equal(matches('/blog/hello/extra'), false);
    assert.equal(matches('/blog'), false);
    assert.equal(matches('/about'), true);
    assert.equal(matches('/en/about'), true);
    assert.equal(matches('/en/us/about'), false);
    assert.equal(matches('/files'), true);
    assert.equal(matches('/files/a/b/c'), true);
    assert.equal(matches('/shop/item-42'), true);
    assert.equal(matches('/shop/thing-42'), false);
    assert.equal(matches('/archive/2026-12'), true);
    assert.equal(matches('/archive/2026'), false);
    assert.equal(matches('/deep/1/2/3/end'), true);
    const t0 = performance.now();
    assert.equal(matches(`/deep/${'a/'.repeat(90)}nope`), false);
    // A segment with more than two parameters degrades to a single-segment wildcard
    assert.equal(matches(`/wide/${'-'.repeat(480)}`), true);
    assert.equal(matches(`/wide/${'-'.repeat(480)}/extra`), false);
    assert.equal(matches(`/${'s/'.repeat(400)}`), false);
    assert.ok(performance.now() - t0 < 200, 'pathological routes and hrefs stay fast');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.2.1: link checks accept /dir/index.html and percent-encoded hrefs, and never probe outside the project', () => {
  const tmp = makeTmp('wis-links-021-');
  try {
    fs.mkdirSync(path.join(tmp, 'src', 'about'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'src', 'caf\u00e9'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'src', 'index.html'),
      page({
        title: 'Link Studio Home Page',
        canonical: 'https://example.com/',
        body: [
          '<a href="/about/index.html">About</a>',
          '<a href="/about/">About slash</a>',
          '<a href="/caf%C3%A9">Cafe</a>',
          `<a href="/${'../'.repeat(12)}etc/hosts">Outside absolute</a>`,
          `<a href="${'../'.repeat(12)}etc/hosts">Outside relative</a>`,
        ].join(''),
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(tmp, 'src', 'about', 'index.html'),
      page({ title: 'About The Link Studio', canonical: 'https://example.com/about' }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(tmp, 'src', 'caf\u00e9', 'index.html'),
      page({ title: 'Studio Cafe Opening Hours', canonical: 'https://example.com/caf%C3%A9' }),
      'utf8'
    );

    fs.writeFileSync(
      path.join(tmp, 'src', '404.html'),
      page({ title: 'Page Not Found At Studio', canonical: 'https://example.com/404' }),
      'utf8'
    );

    const cfg = createStarterConfig({ siteUrl: 'https://example.com', contentDirs: ['src'] });
    const seo = runSeoAudit(tmp, cfg);
    const home = seo.pages.find((p) => p.route === '/');
    assert.equal(home.brokenLocalLinks.length, 2, `broken: ${home.brokenLocalLinks.join(', ')}`);
    assert.ok(home.brokenLocalLinks.every((href) => href.includes('etc/hosts')));

    // The static 404 page is audited but stays out of the sitemap
    assert.deepEqual(selectIndexablePages(cfg, seo.pages).excluded, [
      { route: '/404', file: path.join('src', '404.html'), reason: 'error-page' },
    ]);
    assert.equal(generateSitemapXml(cfg, seo.pages).includes('/404'), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.2.1: robots.txt audit follows RFC 9309 grouping and flags blocked citation crawlers as errors', () => {
  const tmp = makeTmp('wis-robots-021-');
  try {
    fs.mkdirSync(path.join(tmp, 'public'));
    const cfg = createStarterConfig({ siteUrl: 'https://example.com' });
    const write = (content) => fs.writeFileSync(path.join(tmp, 'public', 'robots.txt'), content, 'utf8');
    const audit = () => auditAeoSubstrate(tmp, cfg, []);

    // No blank lines between groups, a blank line inside a group, and a shared multi-agent group
    write(
      [
        'User-agent: ClaudeBot',
        'Allow: /',
        'User-agent: GPTBot',
        'Disallow: /',
        'User-agent: CCBot',
        '',
        'Disallow: /',
        'User-agent: Bytespider',
        'User-agent: Amazonbot',
        'Disallow: /*',
        'User-agent: Googlebot',
        'Disallow: /',
        'User-agent: Bingbot',
        'Allow: /',
        'Sitemap: https://example.com/sitemap.xml',
        '',
      ].join('\n')
    );
    let report = audit();
    assert.deepEqual(report.robotsPolicy.blockedTrainCrawlers, ['GPTBot', 'CCBot', 'Bytespider', 'Amazonbot']);
    assert.ok(report.robotsPolicy.missingTrainBlocks.includes('ClaudeBot'), 'an allowed training crawler is not counted as blocked');
    assert.deepEqual(report.robotsPolicy.blockedCiteCrawlers, ['Googlebot']);
    assert.deepEqual(report.robotsPolicy.allowedCiteCrawlers, ['Bingbot']);
    assert.equal(report.robotsPolicy.missingCiteAllows.includes('Googlebot'), false, 'no double report');
    const blockedFinding = report.findings.find((f) => f.code === 'robots_cite_crawlers_blocked');
    assert.equal(blockedFinding.severity, 'error');
    assert.match(blockedFinding.message, /Googlebot/);

    // A site-wide wildcard block shuts out every citation crawler without its own group
    write('User-agent: *\nDisallow: /\n\nUser-agent: PerplexityBot\nAllow: /\n');
    report = audit();
    assert.equal(report.robotsPolicy.blockedCiteCrawlers.includes('OAI-SearchBot'), true);
    assert.equal(report.robotsPolicy.blockedCiteCrawlers.includes('PerplexityBot'), false);
    assert.deepEqual(report.robotsPolicy.allowedCiteCrawlers, ['PerplexityBot']);
    assert.equal(report.robotsPolicy.missingTrainBlocks.length, 0, 'the wildcard also covers training crawlers');

    // Allow: / next to Disallow: / wins the tie, so the crawler is not blocked
    write('User-agent: Googlebot\nDisallow: /\nAllow: /\n');
    report = audit();
    assert.equal(report.robotsPolicy.blockedCiteCrawlers.includes('Googlebot'), false);

    // The generated policy still audits clean
    fs.rmSync(path.join(tmp, 'public', 'robots.txt'));
    initAeoSubstrate(tmp, cfg, {});
    report = audit();
    assert.equal(report.robotsPolicy.blockedCiteCrawlers.length, 0);
    assert.equal(report.robotsPolicy.missingTrainBlocks.length, 0);
    assert.equal(report.robotsPolicy.missingCiteAllows.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.2.1: quality gate scans Astro, Svelte, mdsvex, and Vue files and skips framework build output by default', () => {
  const tmp = makeTmp('wis-gate-ext-');
  try {
    fs.mkdirSync(path.join(tmp, 'src', 'routes'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'src', 'pages'), { recursive: true });
    fs.mkdirSync(path.join(tmp, '.svelte-kit', 'output'), { recursive: true });
    fs.mkdirSync(path.join(tmp, '.vercel', 'output'), { recursive: true });

    fs.writeFileSync(
      path.join(tmp, 'src', 'routes', '+page.svelte'),
      [
        '<script>',
        '  // seamless in a script block is code, not copy',
        '  const label = "pivotal";',
        '</script>',
        '<h1>A seamless launch</h1>',
        '<div class="card" on:click={open}>Open</div>',
        '<style>',
        '  .card { content: "delve"; }',
        '</style>',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(tmp, 'src', 'pages', 'index.astro'),
      ['---', 'const note = "seamless frontmatter code";', '---', '<h1>We delve into craft</h1>'].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(tmp, 'src', 'Card.vue'),
      '<template>\n  <span @click.prevent="go">Pivotal moment</span>\n</template>\n<script setup>\nconst seamless = 1;\n</script>\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(tmp, 'src', 'routes', 'notes.svx'),
      '<script>\n  const streamline = true;\n</script>\n\n# Notes\n\nThis is groundbreaking work.\n\n```js\nconst seamless = true;\n```\n',
      'utf8'
    );
    fs.writeFileSync(path.join(tmp, '.svelte-kit', 'output', 'built.html'), '<p>Seamless build output</p>', 'utf8');
    fs.writeFileSync(path.join(tmp, '.vercel', 'output', 'built.html'), '<p>Seamless build output</p>', 'utf8');

    const report = runQualityGates([tmp], {
      baseDir: tmp,
      ignorePaths: createStarterConfig().qualityGates.ignorePaths,
    });
    const byFile = Object.fromEntries(report.results.map((r) => [r.file, r.findings]));
    assert.deepEqual(Object.keys(byFile).sort(), [
      'src/Card.vue',
      'src/pages/index.astro',
      'src/routes/+page.svelte',
      'src/routes/notes.svx',
    ]);

    const svelte = byFile['src/routes/+page.svelte'];
    assert.deepEqual(svelte.map((f) => f.code).sort(), ['buzzword_seamless', 'clickable_non_semantic_element']);
    assert.equal(svelte.find((f) => f.code === 'buzzword_seamless').line, 5, 'line numbers survive block stripping');
    assert.equal(svelte.find((f) => f.code === 'buzzword_seamless').count, 1);

    const astro = byFile['src/pages/index.astro'];
    assert.deepEqual(astro.map((f) => [f.code, f.line]), [['buzzword_delve_into', 4], ['buzzword_delve', 4]]);

    const vue = byFile['src/Card.vue'].map((f) => f.code).sort();
    assert.deepEqual(vue, ['buzzword_pivotal', 'buzzword_pivotal_moment', 'clickable_non_semantic_element']);

    assert.deepEqual(byFile['src/routes/notes.svx'].map((f) => [f.code, f.line]), [['buzzword_groundbreaking', 7]]);

    // Default options (no config) ignore the same build folders
    const defaults = runQualityGates([tmp], { baseDir: tmp });
    assert.equal(defaults.results.some((r) => r.file.startsWith('.svelte-kit') || r.file.startsWith('.vercel')), false);

    // Keyboard-accessible Svelte and Vue handlers pass; bare ones do not
    const accessible = scanDesignTells(
      '<div role="button" tabindex="0" on:click={open} on:keydown={onKey}>Open</div>\n<span role="button" @click="go" @keydown.enter="go">Go</span>',
      'ok.svelte'
    );
    assert.equal(accessible.some((f) => f.code === 'clickable_non_semantic_element'), false);
    const bare = scanDesignTells('<div on:click|preventDefault={open}>Open</div>', 'bad.svelte');
    assert.equal(bare.some((f) => f.code === 'clickable_non_semantic_element'), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.2.1: SvelteKit-only discovery applies to SvelteKit projects, not to every routes/ folder', () => {
  // A React project that keeps its pages in src/routes (no svelte.config, no +page files)
  const reactApp = makeTmp('wis-routes-react-');
  try {
    fs.mkdirSync(path.join(reactApp, 'src', 'routes'), { recursive: true });
    fs.writeFileSync(
      path.join(reactApp, 'src', 'routes', 'about.tsx'),
      "export const meta = { title: 'About The React Router Studio', description: 'A plain description that is long enough for the audit length rule.' };\nexport default function About() { return <main><h1>About</h1></main>; }\n",
      'utf8'
    );
    const seo = runSeoAudit(reactApp, createStarterConfig());
    assert.deepEqual(seo.pages.map((p) => p.route), ['/about']);
  } finally {
    fs.rmSync(reactApp, { recursive: true, force: true });
  }

  // A SvelteKit project: helper components stay out, layout-reset pages are found
  const svelteApp = makeTmp('wis-routes-svelte-');
  try {
    fs.mkdirSync(path.join(svelteApp, 'src', 'routes', 'embed'), { recursive: true });
    const sveltePage = (title) =>
      `<svelte:head><title>${title}</title><meta name="description" content="A plain description that is long enough for the audit length rule."><link rel="canonical" href="https://example.com/"></svelte:head><h1>${title}</h1>`;
    fs.writeFileSync(path.join(svelteApp, 'src', 'routes', '+page.svelte'), sveltePage('Svelte Studio Home Page'), 'utf8');
    fs.writeFileSync(path.join(svelteApp, 'src', 'routes', 'embed', '+page@.svelte'), sveltePage('Svelte Embed Widget Page'), 'utf8');
    fs.writeFileSync(path.join(svelteApp, 'src', 'routes', 'Widget.svelte'), '<h1>Helper</h1>', 'utf8');
    fs.writeFileSync(path.join(svelteApp, 'src', 'routes', 'helper.tsx'), 'export const x = <h1>Helper</h1>;', 'utf8');
    const seo = runSeoAudit(svelteApp, createStarterConfig());
    assert.deepEqual(seo.pages.map((p) => p.route).sort(), ['/', '/embed']);
  } finally {
    fs.rmSync(svelteApp, { recursive: true, force: true });
  }
});

test('v0.2.1: topic limit counts open opportunities, and slugs and limits are validated before the ledger changes', () => {
  const tmp = makeTmp('wis-topics-021-');
  try {
    const cfg = createStarterConfig({ siteName: 'Limit Studio', siteUrl: 'https://example.com' });
    const ledgerPath = path.join(tmp, 'topics-ledger.json');

    const all = discoverTopicOpportunities(tmp, cfg, { ledgerPath });
    assert.deepEqual(
      all.opportunities.map((o) => o.slug),
      ['cluster-faq-hub', 'cluster-comparison-guide', 'cluster-case-studies']
    );

    // Closing the top two topics must not leave an empty queue behind a limit of 1
    updateTopicStatus(ledgerPath, ' Cluster-FAQ-Hub ', 'published');
    const limited = discoverTopicOpportunities(tmp, cfg, {
      ledgerPath,
      limit: 1,
      markDismissed: ['cluster-comparison-guide'],
    });
    assert.deepEqual(limited.opportunities.map((o) => o.slug), ['cluster-case-studies']);

    const ledgerBefore = fs.readFileSync(ledgerPath, 'utf8');
    assert.throws(
      () => discoverTopicOpportunities(tmp, cfg, { ledgerPath, markPublished: ['cluster-case-studies', '__proto__'] }),
      /Invalid topic slug/
    );
    assert.throws(() => updateTopicStatus(ledgerPath, '../escape', 'dismissed'), /Invalid topic slug/);
    for (const badLimit of [0, -2, 1.5, Number.NaN]) {
      assert.throws(() => discoverTopicOpportunities(tmp, cfg, { ledgerPath, limit: badLimit }), /positive integer/);
    }
    assert.equal(fs.readFileSync(ledgerPath, 'utf8'), ledgerBefore, 'rejected input leaves the ledger untouched');

    // A ledger file that holds valid JSON of the wrong shape is reset instead of crashing
    fs.writeFileSync(ledgerPath, 'null', 'utf8');
    assert.equal(discoverTopicOpportunities(tmp, cfg, { ledgerPath }).opportunities.length, 3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.2.1: CLI rejects unknown options and missing values with exit code 2 and supports verify --no-record', async () => {
  const studio = path.resolve('examples/studio-site');

  const typo = runCli(['gate', '--dir', studio, '--stagd']);
  assert.equal(typo.status, 2);
  assert.match(typo.stderr, /Unknown option: --stagd/);
  assert.equal(typo.stdout, '', 'no gate output is produced for a mistyped flag');

  const typoJson = runCli(['gate', '--dir', studio, '--copyonly', '--json']);
  assert.equal(typoJson.status, 2);
  assert.deepEqual(JSON.parse(typoJson.stderr), { ok: false, error: 'Unknown option: --copyonly' });

  const missingValue = runCli(['topics', '--dir', studio, '--gsc']);
  assert.equal(missingValue.status, 2);
  assert.match(missingValue.stderr, /--gsc requires a value/);

  const stagedWithPaths = runCli(['gate', '--dir', studio, '--staged', 'README.md']);
  assert.equal(stagedWithPaths.status, 2);
  assert.match(stagedWithPaths.stderr, /cannot be combined with explicit paths/);

  const valueOnBoolean = runCli(['gate', '--dir', studio, '--fix=yes']);
  assert.equal(valueOnBoolean.status, 2);
  assert.match(valueOnBoolean.stderr, /--fix does not take a value/);

  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  for (const flag of ['--no-record', '--staged', '--with-sitemap', '--routes', '--complete']) {
    assert.ok(help.stdout.includes(flag), `help documents ${flag}`);
  }

  const tmp = makeTmp('wis-cli-021-');
  const server = http.createServer((req, res) => {
    if (req.url === '/robots.txt') return res.end('User-agent: *\nAllow: /\n');
    if (req.url === '/llms.txt') return res.end('# Studio\n\n> Summary.\n');
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(page({ title: 'CLI Verify Studio Home', canonical: 'https://example.com/' }));
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    return res.end('Not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    const ledger = path.join(tmp, '.wis', 'receipts.jsonl');

    const dry = await execFileAsync(process.execPath, [BIN, 'verify', url, '--dir', tmp, '--no-record', '--json']);
    assert.equal(JSON.parse(dry.stdout).state, 'CLOSED_VERIFIED');
    assert.equal(fs.existsSync(ledger), false, '--no-record leaves the ledger alone');

    await execFileAsync(process.execPath, [BIN, 'verify', url, '--dir', tmp, '--json']);
    assert.equal(fs.readFileSync(ledger, 'utf8').trim().split('\n').length, 1, 'verify records by default');

    for (const badLimit of ['0', '-3', 'abc', '2.5']) {
      const res = runCli(['topics', '--dir', tmp, '--limit', badLimit]);
      assert.equal(res.status, 1, `--limit ${badLimit}`);
      assert.match(res.stderr, /--limit must be a positive integer/);
    }
    assert.equal(fs.existsSync(path.join(tmp, '.wis', 'topics-ledger.json')), false);

    const badSlug = runCli(['topics', '--dir', tmp, '--complete', 'Not A Slug']);
    assert.equal(badSlug.status, 1);
    assert.match(badSlug.stderr, /Invalid topic slug/);

    const badUrl = runCli(['init', '--dir', path.join(tmp, 'fresh'), '--url', 'not a url']);
    assert.equal(badUrl.status, 1);
    assert.match(badUrl.stderr, /Invalid --url value/);
    assert.equal(fs.existsSync(path.join(tmp, 'fresh', 'wis.config.json')), false);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.2.1: config rejects site URLs with credentials, queries, or whitespace, and ships build-folder ignores', () => {
  const base = createStarterConfig();
  for (const siteUrl of [
    'https://user:pass@example.com',
    'https://example.com/?utm=1',
    'https://example.com/#top',
    'https://exa mple.com',
    'ftp://example.com',
    'https://',
  ]) {
    const res = validateConfig({ ...base, siteUrl });
    assert.equal(res.valid, false, `expected invalid siteUrl: ${siteUrl}`);
    assert.ok(res.errors.some((e) => e.startsWith('siteUrl')));
  }
  assert.equal(validateConfig({ ...base, siteUrl: 'https://example.com/docs/' }).valid, true);
  assert.equal(validateConfig({ ...base, siteUrl: 'http://localhost:4321' }).valid, true);

  for (const dir of ['node_modules', '.svelte-kit', '.astro', '.vercel', '.nuxt', '.output', 'coverage']) {
    assert.ok(base.qualityGates.ignorePaths.includes(dir), `default ignorePaths has ${dir}`);
  }
});

test('v0.2.1: live connectors apply timeouts, parse provider payloads accurately, and screen their inputs', async () => {
  // Clarity: sessions come from the Traffic metric, not from the number of metric blocks
  const clarityPayload = [
    { metricName: 'DeadClickCount', information: [{ sessionsCount: '9', URL: 'https://example.com/' }] },
    {
      metricName: 'Traffic',
      information: [
        { totalSessionCount: '120', totalBotSessionCount: '4', URL: 'https://example.com/' },
        { totalSessionCount: 30, URL: 'https://example.com/pricing' },
        { totalSessionCount: '15', URL: 'https://example.com/' },
        { totalSessionCount: 'n/a', URL: 'https://example.com/broken' },
      ],
    },
  ];
  assert.deepEqual(parseClarityTraffic(clarityPayload), [
    { path: 'https://example.com/', sessions: 135 },
    { path: 'https://example.com/pricing', sessions: 30 },
  ]);
  assert.deepEqual(parseClarityTraffic({ unexpected: true }), []);

  const clarityCalls = [];
  const clarity = new ClarityConnector(
    { WIS_CLARITY_PROJECT_ID: 'demo', WIS_CLARITY_API_TOKEN: 'placeholder' },
    {
      fetchImpl: async (url, init) => {
        clarityCalls.push({ url: String(url), hasSignal: init.signal instanceof AbortSignal });
        return Response.json(clarityPayload);
      },
    }
  );
  const summary = await clarity.fetchSummary({ siteUrl: 'https://example.com', days: 30 });
  assert.equal(summary.totalSessions, 165);
  assert.equal(summary.windowDays, 3, 'window is clamped to the 1 to 3 days the API serves');
  assert.equal(summary.topPages[0].sessions, 135);
  assert.ok(clarityCalls[0].url.includes('numOfDays=3'));
  assert.equal(clarityCalls[0].hasSignal, true, 'requests carry a timeout signal');
  assert.equal((await clarity.fetchSummary({ siteUrl: 'https://example.com', days: 0 })).windowDays, 1);

  // IndexNow: only same-host URLs are submitted, duplicates collapse, and an empty batch makes no request
  const indexBodies = [];
  const indexnow = new BingIndexNowConnector(
    { WIS_INDEXNOW_KEY: 'placeholderkey' },
    {
      fetchImpl: async (_url, init) => {
        indexBodies.push(JSON.parse(init.body));
        return new Response(null, { status: 202 });
      },
    }
  );
  const submitted = await indexnow.submitUrls({
    siteUrl: 'https://example.com',
    urls: [
      'https://example.com/a',
      'https://example.com/a',
      'https://other.example.org/b',
      'not a url',
      'https://example.com/c',
    ],
  });
  assert.equal(submitted.accepted, true);
  assert.deepEqual(submitted.submittedUrls, ['https://example.com/a', 'https://example.com/c']);
  assert.deepEqual(indexBodies[0].urlList, ['https://example.com/a', 'https://example.com/c']);
  assert.equal(indexBodies[0].keyLocation, 'https://example.com/placeholderkey.txt');
  assert.match(submitted.message, /Skipped 3 URL\(s\)/);

  const none = await indexnow.submitUrls({ siteUrl: 'https://example.com', urls: ['https://other.example.org/x'] });
  assert.equal(none.accepted, false);
  assert.equal(indexBodies.length, 1, 'no request is sent for an empty same-host batch');

  // Anthropic: current default model, overridable by env
  assert.equal(DEFAULT_ANTHROPIC_MODEL, 'claude-sonnet-5-5');
  const llmBodies = [];
  const llmFetch = async (_url, init) => {
    llmBodies.push(JSON.parse(init.body));
    return Response.json({ content: [{ type: 'text', text: 'Summary.' }], usage: { input_tokens: 3, output_tokens: 2 } });
  };
  const llm = await new AnthropicLlmConnector({ WIS_ANTHROPIC_API_KEY: 'placeholder' }, { fetchImpl: llmFetch }).complete({
    prompt: 'Summarize.',
  });
  assert.equal(llm.model, DEFAULT_ANTHROPIC_MODEL);
  assert.equal(llmBodies[0].model, DEFAULT_ANTHROPIC_MODEL);
  await new AnthropicLlmConnector(
    { WIS_ANTHROPIC_API_KEY: 'placeholder', WIS_LLM_MODEL: 'custom-model-id' },
    { fetchImpl: llmFetch }
  ).complete({ prompt: 'Summarize.' });
  assert.equal(llmBodies[1].model, 'custom-model-id');

  // A provider that never answers is cut off with a named timeout error
  const hanging = new AnthropicLlmConnector(
    { WIS_ANTHROPIC_API_KEY: 'placeholder' },
    {
      timeoutMs: 60,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason));
        }),
    }
  );
  await assert.rejects(() => hanging.complete({ prompt: 'Hello' }), /Anthropic API request timed out after 60 ms\./);

  // Firecrawl: metadata and non-http targets are refused before the API is called
  let firecrawlCalls = 0;
  const firecrawl = new FirecrawlConnector(
    { WIS_FIRECRAWL_API_KEY: 'placeholder' },
    {
      fetchImpl: async () => {
        firecrawlCalls += 1;
        return Response.json({ data: { markdown: '# Page', metadata: { title: 'Page', statusCode: 200 } } });
      },
    }
  );
  await assert.rejects(() => firecrawl.scrapeUrl('http://169.254.169.254/latest/meta-data/'), /Blocked verification URL/);
  await assert.rejects(() => firecrawl.scrapeUrl('file:///etc/hosts'), /http:|https:/);
  assert.equal(firecrawlCalls, 0);
  const scraped = await firecrawl.scrapeUrl('https://example.com/page');
  assert.equal(scraped.markdown, '# Page');
  assert.equal(firecrawlCalls, 1);
});
