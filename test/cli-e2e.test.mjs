import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const BIN = path.resolve('bin/wis.mjs');

async function runCli(args, cwd = process.cwd()) {
  const { stdout } = await execFileAsync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
  });
  return stdout;
}

test('CLI init --claude installs config, CLAUDE.md, slash commands, and .mcp.json', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-cli-init-'));
  try {
    const out = await runCli(['init', '--dir', tmp, '--name', 'Demo Site', '--url', 'https://example.com', '--claude', '--json']);
    const parsed = JSON.parse(out);
    assert.equal(parsed.ok, true);
    assert.equal(fs.existsSync(path.join(tmp, 'wis.config.json')), true);
    assert.equal(fs.existsSync(path.join(tmp, 'CLAUDE.md')), true);
    assert.equal(fs.existsSync(path.join(tmp, '.mcp.json')), true);
    assert.equal(fs.existsSync(path.join(tmp, '.claude', 'commands', 'wis-audit.md')), true);
    assert.equal(fs.existsSync(path.join(tmp, '.claude', 'commands', 'wis-gate.md')), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI end-to-end workflow against examples/studio-site and local HTTP verify', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-cli-e2e-'));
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
      <meta name="description" content="Studio website verified over local HTTP.">
      <link rel="canonical" href="https://example.com/">
    </head><body><h1>Northstar Studio</h1></body></html>`);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    const auditJson = JSON.parse(await runCli(['audit', '--dir', 'examples/studio-site', '--json']));
    assert.equal(auditJson.seo.score, 100);
    assert.ok(auditJson.aeo.score >= 95);

    const topicsJson = JSON.parse(
      await runCli([
        'topics',
        '--dir',
        'examples/studio-site',
        '--gsc',
        'examples/studio-site/sample-gsc.csv',
        '--ledger',
        path.join(tmp, 'topics-ledger.json'),
        '--json',
      ])
    );
    assert.ok(topicsJson.opportunities.length >= 4);

    const gateJson = JSON.parse(await runCli(['gate', 'examples/studio-site', '--json']));
    assert.equal(gateJson.pass, true);
    assert.equal(gateJson.totalFindings, 0);

    const dashPath = path.join(tmp, 'wis-dashboard.html');
    const dashJson = JSON.parse(
      await runCli([
        'dashboard',
        '--dir',
        'examples/studio-site',
        '--gsc',
        'examples/studio-site/sample-gsc.csv',
        '--out',
        dashPath,
        '--json',
      ])
    );
    assert.equal(dashJson.gatePass, true);
    assert.equal(fs.existsSync(dashPath), true);

    const dashGate = JSON.parse(await runCli(['gate', dashPath, '--json']));
    assert.equal(dashGate.pass, true);
    assert.equal(dashGate.totalFindings, 0);

    const verifyJson = JSON.parse(
      await runCli(['verify', `http://127.0.0.1:${port}`, '--dir', tmp, '--routes', '/', '--json'])
    );
    assert.equal(verifyJson.passed, true);
    assert.equal(verifyJson.state, 'CLOSED_VERIFIED');
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(path.resolve('examples/studio-site/.wis'), { recursive: true, force: true });
  }
});

test('OSS hygiene scanner exits 0 across the repository', async () => {
  const { stdout } = await execFileAsync(
    process.execPath,
    [path.resolve('scripts/check-oss-hygiene.mjs')],
    { encoding: 'utf8' }
  );
  assert.ok(stdout.includes('PASS [OSS Hygiene]'));
});
