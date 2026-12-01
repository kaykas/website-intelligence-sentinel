import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createStarterConfig,
  loadConfig,
  validateConfig,
} from '../dist/config.js';
import {
  LANE_STATES,
  appendReceipt,
  createLaneResult,
  getLedgerPath,
  isValidLaneState,
  readReceipts,
  summarizeReceipts,
} from '../dist/contracts.js';

test('config starter and validator handle valid and invalid inputs', () => {
  const starter = createStarterConfig({ siteName: 'Beacon Works', siteUrl: 'example.com/' });
  assert.equal(starter.siteUrl, 'https://example.com');
  const ok = validateConfig(starter);
  assert.equal(ok.valid, true);
  assert.equal(ok.errors.length, 0);

  const bad = validateConfig({ schemaVersion: 2, siteName: '', siteUrl: 'not-a-url' });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.length >= 3);
});

test('loadConfig falls back cleanly when wis.config.json is absent', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-cfg-'));
  try {
    const loaded = loadConfig(tmp);
    assert.equal(loaded.configPath, null);
    assert.equal(loaded.config.schemaVersion, 1);
    assert.equal(loaded.config.connectors.searchConsole, 'mock');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('LaneResultV1 enforces 8 states and evidence invariant for CLOSED_VERIFIED', () => {
  assert.equal(LANE_STATES.length, 8);
  assert.equal(isValidLaneState('CLOSED_VERIFIED'), true);
  assert.equal(isValidLaneState('MADE_UP_STATE'), false);

  assert.throws(() =>
    createLaneResult({
      laneId: 'verify',
      siteUrl: 'https://example.com',
      state: 'CLOSED_VERIFIED',
      summary: 'No evidence provided',
      evidence: {},
    })
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-ledger-'));
  try {
    const ledgerPath = getLedgerPath(tmp);
    const r1 = createLaneResult({
      laneId: 'audit',
      siteUrl: 'https://example.com',
      state: 'PROPOSED',
      summary: 'Initial baseline audit',
      score: 88,
      evidence: { pagesScanned: 4 },
    });
    const r2 = createLaneResult({
      laneId: 'verify',
      siteUrl: 'https://example.com',
      state: 'CLOSED_VERIFIED',
      summary: 'All live routes passed',
      score: 100,
      evidence: { checked: 3 },
    });

    appendReceipt(ledgerPath, r1);
    appendReceipt(ledgerPath, r2);

    const readBack = readReceipts(ledgerPath);
    assert.equal(readBack.length, 2);
    const summary = summarizeReceipts(readBack);
    assert.equal(summary.total, 2);
    assert.equal(summary.byState.PROPOSED, 1);
    assert.equal(summary.byState.CLOSED_VERIFIED, 1);
    assert.equal(summary.latestByLane.verify.state, 'CLOSED_VERIFIED');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
