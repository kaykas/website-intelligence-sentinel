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

test('MCP stdio server handles initialize, tools/list, and all 6 tools/call requests', async () => {
  const studioDir = path.resolve('examples/studio-site');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-mcp-'));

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
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!DOCTYPE html><html><head>
      <title>Northstar Studio</title>
      <meta name="description" content="Studio website tested over MCP.">
      <link rel="canonical" href="https://example.com/">
    </head><body><h1>Northstar Studio</h1></body></html>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const client = createMcpClient(['--dir', studioDir]);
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
      'wis_audit',
      'wis_dashboard',
      'wis_gate',
      'wis_topics',
      'wis_verify',
    ]);

    const auditRes = await client.request('tools/call', {
      name: 'wis_audit',
      arguments: { dir: studioDir },
    });
    const auditPayload = JSON.parse(auditRes.result.content[0].text);
    assert.equal(auditPayload.seo.score, 100);

    const aeoRes = await client.request('tools/call', {
      name: 'wis_aeo_check',
      arguments: { dir: studioDir },
    });
    const aeoPayload = JSON.parse(aeoRes.result.content[0].text);
    assert.equal(aeoPayload.hasLlmsTxt, true);

    const topicsRes = await client.request('tools/call', {
      name: 'wis_topics',
      arguments: { dir: studioDir, gscCsvPath: 'sample-gsc.csv', limit: 3 },
    });
    const topicsPayload = JSON.parse(topicsRes.result.content[0].text);
    assert.equal(topicsPayload.opportunities.length, 3);

    const gateRes = await client.request('tools/call', {
      name: 'wis_gate',
      arguments: { dir: studioDir, paths: ['src', 'public'] },
    });
    const gatePayload = JSON.parse(gateRes.result.content[0].text);
    assert.equal(gatePayload.pass, true);
    assert.equal(gateRes.result.isError, false);

    const verifyRes = await client.request('tools/call', {
      name: 'wis_verify',
      arguments: {
        url: `http://127.0.0.1:${port}`,
        routes: ['/'],
        dir: tmp,
        record: true,
      },
    });
    const verifyPayload = JSON.parse(verifyRes.result.content[0].text);
    assert.equal(verifyPayload.state, 'CLOSED_VERIFIED');

    const dashOut = path.join(tmp, 'mcp-dashboard.html');
    const dashRes = await client.request('tools/call', {
      name: 'wis_dashboard',
      arguments: { dir: studioDir, outPath: dashOut, gscCsvPath: 'sample-gsc.csv' },
    });
    const dashPayload = JSON.parse(dashRes.result.content[0].text);
    assert.equal(dashPayload.gatePass, true);
    assert.equal(fs.existsSync(dashOut), true);

    const badTool = await client.request('tools/call', {
      name: 'wis_nonexistent',
      arguments: {},
    });
    assert.equal(badTool.error.code, -32601);
  } finally {
    await client.close();
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    // Clean up any topics ledger created in studioDir/.wis during test
    fs.rmSync(path.join(studioDir, '.wis'), { recursive: true, force: true });
  }
});
