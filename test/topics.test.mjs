import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../dist/config.js';
import { parseGscCsv } from '../dist/connectors/index.js';
import { discoverTopicOpportunities } from '../dist/protocols/topics.js';

test('discoverTopicOpportunities scores GSC queries and deduplicates via ledger', () => {
  const studioDir = path.resolve('examples/studio-site');
  const { config, rootDir } = loadConfig(studioDir);
  const queries = parseGscCsv(fs.readFileSync(path.join(studioDir, 'sample-gsc.csv'), 'utf8'));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-topics-'));
  const ledgerPath = path.join(tmp, 'topics-ledger.json');

  try {
    const first = discoverTopicOpportunities(rootDir, config, {
      queries,
      ledgerPath,
    });

    assert.equal(first.queriesAnalyzed, queries.length);
    assert.ok(first.opportunities.length >= 4);
    assert.ok(first.opportunities.some((o) => o.category === 'striking-distance'));
    assert.ok(first.opportunities.some((o) => o.category === 'cluster-gap'));
    assert.ok(first.opportunities.every((o) => o.isNew === true));

    // Verify priority descending order
    for (let i = 1; i < first.opportunities.length; i += 1) {
      assert.ok(first.opportunities[i - 1].priority >= first.opportunities[i].priority);
    }

    // Second run sees existing entries as non-new
    const second = discoverTopicOpportunities(rootDir, config, {
      queries,
      ledgerPath,
    });
    assert.ok(second.opportunities.every((o) => o.isNew === false));

    // Marking one slug published excludes it from future runs
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    const publishedSlug = first.opportunities[0].slug;
    ledger.entries[publishedSlug].status = 'published';
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2), 'utf8');

    const third = discoverTopicOpportunities(rootDir, config, {
      queries,
      ledgerPath,
    });
    assert.equal(
      third.opportunities.some((o) => o.slug === publishedSlug),
      false
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
