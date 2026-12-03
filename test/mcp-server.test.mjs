import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const BIN = path.resolve('bin/wis.mjs');

function createMcpClient(args = []) {
  const child = spawn(process.execPath, [BIN, 'mcp', ...args], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let buffer = '';
  const pending = new Map();

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const resolver = pending.get(msg.id);
      if (resolver) {
        pending.delete(msg.id);
        resolver(msg);
      }
    }
  });

  let nextId = 1;
  return {
    request(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`MCP request timed out: ${method}`));
        }, 10_000);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    notify(method, params = {}) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    close() {
      child.stdin.end();
      return new Promise((resolve) => child.once('exit', resolve));
    },
  };
}

test('MCP stdio server handles initialize, tools/list, and all 7 tools/call requests inside project root', async () => {
  const studioSrc = path.resolve('examples/studio-site');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-mcp-'));
  fs.cpSync(studioSrc, tmp, { recursive: true });

  const server = http.createServer((req, res) => {
    if (req.url === '/robots.txt') {
      res.writeHead(200);
      res.end('User-agent: *\nAllow: /\n');
      return;
    }
    if (req.url === '/llms.txt') {
      res.writeHead(200);
      res.end('# Northstar Studio\n\n> Studio site.\n');
      return;
    }
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!DOCTYPE html><html><head>
      <title>Northstar Studio</title>
      <meta name="description" content="Studio website tested over MCP.">
      <link rel="canonical" href="https://example.com/">
    </head><body><h1>Northstar Studio</h1></body></html>`);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const client = createMcpClient(['--dir', tmp]);
  try {
    const init = await client.request('initialize', {
      protocolVersion: '2024-11-05',
      clientInfo: { name: 'test-client', version: '0.1.0' },
      capabilities: {},
    });
    assert.equal(init.result.serverInfo.name, 'wis-oss');
    client.notify('notifications/initialized');

    const ping = await client.request('ping');
    assert.deepEqual(ping.result, {});

    const listed = await client.request('tools/list');
    const toolNames = listed.result.tools.map((t) => t.name).sort();
    assert.deepEqual(toolNames, [
      'wis_aeo_check',
      'wis_aeo_init',
      'wis_audit',
      'wis_dashboard',
      'wis_gate',
      'wis_topics',
      'wis_verify',
    ]);

    const auditRes = await client.request('tools/call', {
      name: 'wis_audit',
      arguments: { dir: '.' },
    });
    const auditPayload = JSON.parse(auditRes.result.content[0].text);
    assert.equal(auditPayload.seo.score, 100);

    const aeoRes = await client.request('tools/call', {
      name: 'wis_aeo_check',
      arguments: { dir: '.' },
    });
    const aeoPayload = JSON.parse(aeoRes.result.content[0].text);
    assert.equal(aeoPayload.hasLlmsTxt, true);

    const aeoInitRes = await client.request('tools/call', {
      name: 'wis_aeo_init',
      arguments: { dir: '.', dryRun: true, includeSitemap: true, force: true },
    });
    const aeoInitPayload = JSON.parse(aeoInitRes.result.content[0].text);
    assert.equal(aeoInitPayload.dryRun, true);
    assert.equal(aeoInitPayload.written.length, 4);

    const topicsRes = await client.request('tools/call', {
      name: 'wis_topics',
      arguments: { dir: '.', gscCsvPath: 'sample-gsc.csv', limit: 3 },
    });
    const topicsPayload = JSON.parse(topicsRes.result.content[0].text);
    assert.equal(topicsPayload.opportunities.length, 3);

    const gateRes = await client.request('tools/call', {
      name: 'wis_gate',
      arguments: { dir: '.', paths: ['src', 'public'] },
    });
    const gatePayload = JSON.parse(gateRes.result.content[0].text);
    assert.equal(gatePayload.pass, true);
    assert.equal(gateRes.result.isError, false);

    const verifyRes = await client.request('tools/call', {
      name: 'wis_verify',
      arguments: {
        url: `http://127.0.0.1:${port}`,
        routes: ['/'],
        dir: '.',
        record: true,
      },
    });
    const verifyPayload = JSON.parse(verifyRes.result.content[0].text);
    assert.equal(verifyPayload.state, 'CLOSED_VERIFIED');

    const dashOut = path.join(tmp, 'mcp-dashboard.html');
    const dashRes = await client.request('tools/call', {
      name: 'wis_dashboard',
      arguments: { dir: '.', outPath: 'mcp-dashboard.html', gscCsvPath: 'sample-gsc.csv' },
    });
    const dashPayload = JSON.parse(dashRes.result.content[0].text);
    assert.equal(dashPayload.gatePass, true);
    assert.equal(fs.existsSync(dashOut), true);

    const badTool = await client.request('tools/call', {
      name: 'wis_nonexistent',
      arguments: {},
    });
    // MCP spec: unknown tool names are an Invalid params (-32602) protocol error
    assert.equal(badTool.error.code, -32602);
  } finally {
    await client.close();
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('MCP server rejects path escapes for dir, paths, outPath, and gscCsvPath', async () => {
  const studioSrc = path.resolve('examples/studio-site');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-mcp-escape-'));
  const outsideFile = path.join(os.tmpdir(), `wis-outside-${Date.now()}.txt`);
  fs.cpSync(studioSrc, tmp, { recursive: true });
  fs.writeFileSync(outsideFile, 'SECRET_OUTSIDE_CONTENT\n', 'utf8');

  const client = createMcpClient(['--dir', tmp]);
  try {
    await client.request('initialize', {
      protocolVersion: '2024-11-05',
      clientInfo: { name: 'escape-test', version: '0.1.0' },
      capabilities: {},
    });

    // 1. dir escape via relative traversal and absolute path
    const dirEscapeRel = await client.request('tools/call', {
      name: 'wis_audit',
      arguments: { dir: '..' },
    });
    assert.equal(dirEscapeRel.result.isError, true);
    assert.equal(
      dirEscapeRel.result.content[0].text,
      'Access denied: path must remain inside the project root.'
    );

    const dirEscapeAbs = await client.request('tools/call', {
      name: 'wis_aeo_check',
      arguments: { dir: os.tmpdir() },
    });
    assert.equal(dirEscapeAbs.result.isError, true);
    assert.equal(
      dirEscapeAbs.result.content[0].text,
      'Access denied: path must remain inside the project root.'
    );

    // 2. paths escape in wis_gate
    const pathsEscape = await client.request('tools/call', {
      name: 'wis_gate',
      arguments: { paths: ['src', '../outside.md'] },
    });
    assert.equal(pathsEscape.result.isError, true);
    assert.equal(
      pathsEscape.result.content[0].text,
      'Access denied: path must remain inside the project root.'
    );

    // 3. outPath escape in wis_dashboard
    const outPathEscape = await client.request('tools/call', {
      name: 'wis_dashboard',
      arguments: { outPath: '../escaped-dashboard.html' },
    });
    assert.equal(outPathEscape.result.isError, true);
    assert.equal(
      outPathEscape.result.content[0].text,
      'Access denied: path must remain inside the project root.'
    );

    // 4. gscCsvPath escape in wis_topics and wis_dashboard
    const gscEscapeTopics = await client.request('tools/call', {
      name: 'wis_topics',
      arguments: { gscCsvPath: outsideFile },
    });
    assert.equal(gscEscapeTopics.result.isError, true);
    assert.equal(
      gscEscapeTopics.result.content[0].text,
      'Access denied: path must remain inside the project root.'
    );
    assert.equal(gscEscapeTopics.result.content[0].text.includes('SECRET_OUTSIDE_CONTENT'), false);

    const gscEscapeDash = await client.request('tools/call', {
      name: 'wis_dashboard',
      arguments: { gscCsvPath: '../../etc/passwd' },
    });
    assert.equal(gscEscapeDash.result.isError, true);
    assert.equal(
      gscEscapeDash.result.content[0].text,
      'Access denied: path must remain inside the project root.'
    );

    // 5. wis_verify blocks cloud metadata IPs and non-http schemes
    const ssrfMeta = await client.request('tools/call', {
      name: 'wis_verify',
      arguments: { url: 'http://169.254.169.254/latest/meta-data/' },
    });
    assert.equal(ssrfMeta.result.isError, true);
    assert.match(ssrfMeta.result.content[0].text, /metadata|link-local/i);

    const fileScheme = await client.request('tools/call', {
      name: 'wis_verify',
      arguments: { url: 'file:///etc/passwd' },
    });
    assert.equal(fileScheme.result.isError, true);
    assert.match(fileScheme.result.content[0].text, /http:|https:/i);
  } finally {
    await client.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(outsideFile, { force: true });
  }
});
