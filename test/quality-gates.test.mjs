import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  runQualityGates,
  scanCopyTells,
  scanDesignTells,
  scrubCopyText,
} from '../dist/protocols/quality-gates.js';

test('copy gate detects AI writing tells and em-dashes while skipping code fences', () => {
  const prose = [
    'Great question! Here is why this serves as a testament to our seamless platform.',
    'Let us delve into a game-changer \u2014 in order to streamline work.',
    '```js',
    '// Code block should be ignored: delve seamless \u2014',
    '```',
  ].join('\n');

  const findings = scanCopyTells(prose, 'draft.md');
  const codes = new Set(findings.map((f) => f.code));
  assert.ok(codes.has('chatbot_opener'));
  assert.ok(codes.has('copula_serves_testament'));
  assert.ok(codes.has('buzzword_seamless'));
  assert.ok(codes.has('buzzword_delve_into'));
  assert.ok(codes.has('buzzword_game_changer'));
  assert.ok(codes.has('no_em_dash'));
  assert.ok(codes.has('filler_in_order_to'));
  assert.ok(codes.has('buzzword_streamline'));

  const scrubbed = scrubCopyText(prose, '.md');
  assert.ok(scrubbed.includes('// Code block should be ignored: delve seamless \u2014'));
  const after = scanCopyTells(scrubbed, 'draft.md');
  assert.equal(after.length, 0);
});

test('design gate detects all deterministic AI design tells and ignores comments', () => {
  const dirtyHtml = `
    <!-- ignored comment: border-left: 6px solid #000; backdrop-blur -->
    <style>
      .eyebrow { text-transform: uppercase; }
      .a { text-transform: uppercase; }
      .b { text-transform: uppercase; }
      .card {
        border-left: 5px solid #222;
        backdrop-filter: blur(12px);
        background: linear-gradient(90deg, #6366f1, #7c3aed);
        transition: all 0.2s ease;
        will-change: all;
        outline: none;
        transform: scale(0);
      }
    </style>
    <Hero eyebrow="Intro" />
    <div className="uppercase tracking-widest">Tag</div>
    <span style="text-transform: uppercase; letter-spacing: 0.1em">Kicker</span>
    <p>STEP 01: Launch</p>
    <h1>Build <span className="text-indigo-500">faster</span></h1>
    <p>THREE CORE RULES</p>
    <span className="rounded-full animate-ping"></span>
    <p>Not Just Fast, It's Better \u2014 The Old Way vs. The New Way</p>
    <div onClick={run}>Click</div>
    <a href="#">Placeholder</a>
  `;

  const findings = scanDesignTells(dirtyHtml, 'dirty.tsx');
  const codes = new Set(findings.map((f) => f.code));

  const expectedCodes = [
    'eyebrow_or_kicker_class',
    'tailwind_uppercase_eyebrow',
    'inline_uppercase_eyebrow',
    'eyebrow_prop',
    'excessive_uppercase_rules',
    'mechanical_step_or_numbered_badge',
    'left_border_or_cycling_accent_rails',
    'mid_headline_color_span',
    'formulaic_three_rules_stack',
    'unearned_glassmorphism',
    'generic_ai_tech_gradient',
    'floating_status_ping_dot',
    'no_em_dash',
    'rhetorical_ai_cliches',
    'transition_all',
    'will_change_all',
    'outline_none_without_focus',
    'clickable_non_semantic_element',
    'inert_placeholder_link',
    'scale_zero_entrance',
  ];

  for (const code of expectedCodes) {
    assert.ok(codes.has(code), `Expected design tell ${code} to be detected`);
  }
});

test('runQualityGates --fix scrubs copy tells in place and re-verifies pass', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wis-gate-fix-'));
  try {
    const file = path.join(tmp, 'note.md');
    fs.writeFileSync(
      file,
      'We built this tool in order to streamline audits \u2014 with seamless output.\n',
      'utf8'
    );

    const before = runQualityGates([file]);
    assert.equal(before.pass, false);

    const fixed = runQualityGates([file], { fix: true });
    assert.equal(fixed.pass, true);
    assert.equal(fixed.filesFixed, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('dogfood quality gate passes on README, docs, claude-kit, and examples/studio-site', () => {
  const report = runQualityGates([
    'README.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    'docs',
    'claude-kit',
    'examples/studio-site',
  ]);
  assert.equal(
    report.pass,
    true,
    `Dogfood gate failed with findings: ${JSON.stringify(
      report.results.filter((r) => !r.pass),
      null,
      2
    )}`
  );
});
