import fs from 'node:fs';
import path from 'node:path';

export type GateKind = 'copy' | 'design';

export interface QualityFinding {
  gate: GateKind;
  code: string;
  file: string;
  line: number;
  count: number;
  sample: string;
  action: string;
}

export interface FileGateResult {
  file: string;
  pass: boolean;
  fixed: boolean;
  findings: QualityFinding[];
}

export interface QualityGateReport {
  apiVersion: 1;
  type: 'wis.quality_gate.v1';
  pass: boolean;
  filesChecked: number;
  filesFixed: number;
  totalFindings: number;
  copyFindings: number;
  designFindings: number;
  results: FileGateResult[];
}

export interface CopyRule {
  code: string;
  pattern: RegExp;
  replacement: string;
  action: string;
}

export const COPY_TELL_RULES: CopyRule[] = [
  // Chatbot / meta openers and closers
  {
    code: 'chatbot_opener',
    pattern: /^(?:great question!|certainly!|of course!|here is an overview:?|here's what you need to know:?)\s*/gim,
    replacement: '',
    action: 'Remove conversational AI opener and lead directly with the point.',
  },
  {
    code: 'chatbot_closer',
    pattern: /(?:i hope this helps!|let me know if you'd like me to expand[^\n]*|the future looks bright[^\n]*)/gi,
    replacement: '',
    action: 'Delete generic AI sign-off and end with concrete next steps.',
  },
  // Copula avoidance
  {
    code: 'copula_serves_testament',
    pattern: /\bserves as a testament to\b/gi,
    replacement: 'shows',
    action: 'Replace "serves as a testament to" with "shows".',
  },
  {
    code: 'copula_serves_example',
    pattern: /\bserves as an example of\b/gi,
    replacement: 'is an example of',
    action: 'Replace "serves as an example of" with "is an example of".',
  },
  {
    code: 'copula_serves_as_a',
    pattern: /\bserves as a\b/gi,
    replacement: 'is a',
    action: 'Replace "serves as a" with "is a".',
  },
  {
    code: 'copula_serves_as_an',
    pattern: /\bserves as an\b/gi,
    replacement: 'is an',
    action: 'Replace "serves as an" with "is an".',
  },
  {
    code: 'copula_stands_testament',
    pattern: /\bstands as a testament to\b/gi,
    replacement: 'proves',
    action: 'Replace "stands as a testament to" with "proves".',
  },
  {
    code: 'copula_stands_as_a',
    pattern: /\bstands as a\b/gi,
    replacement: 'is a',
    action: 'Replace "stands as a" with "is a".',
  },
  {
    code: 'copula_stands_as_an',
    pattern: /\bstands as an\b/gi,
    replacement: 'is an',
    action: 'Replace "stands as an" with "is an".',
  },
  {
    code: 'copula_functions_as',
    pattern: /\bfunctions as a\b/gi,
    replacement: 'is a',
    action: 'Replace "functions as a" with "is a".',
  },
  {
    code: 'copula_boasts',
    pattern: /\bboasts a\b/gi,
    replacement: 'has a',
    action: 'Replace "boasts a" with "has a".',
  },
  {
    code: 'copula_features_a',
    pattern: /\bfeatures a\b/gi,
    replacement: 'has a',
    action: 'Replace "features a" with "has a".',
  },
  // AI buzzwords & marketing cliches
  {
    code: 'buzzword_pivotal_moment',
    pattern: /\bpivotal moment\b/gi,
    replacement: 'turning point',
    action: 'Replace "pivotal moment" with "turning point".',
  },
  {
    code: 'buzzword_pivotal',
    pattern: /\bpivotal\b/gi,
    replacement: 'critical',
    action: 'Replace "pivotal" with "critical" or "key".',
  },
  {
    code: 'buzzword_groundbreaking',
    pattern: /\bgroundbreaking\b/gi,
    replacement: 'new',
    action: 'Replace "groundbreaking" with concrete specifics.',
  },
  {
    code: 'buzzword_evolving_landscape',
    pattern: /\bevolving landscape\b/gi,
    replacement: 'market',
    action: 'Replace "evolving landscape" with "market" or the exact industry.',
  },
  {
    code: 'buzzword_rapidly_evolving',
    pattern: /\brapidly evolving\b/gi,
    replacement: 'changing',
    action: 'Replace "rapidly evolving" with "changing".',
  },
  {
    code: 'buzzword_seamless',
    pattern: /\bseamless(?:ly)?\b/gi,
    replacement: 'direct',
    action: 'Replace "seamless" with a concrete verb or "direct".',
  },
  {
    code: 'buzzword_streamline',
    pattern: /\bstreamlin(?:e|es|ed|ing)\b/gi,
    replacement: 'simplify',
    action: 'Replace "streamline" with "simplify" or "cut".',
  },
  {
    code: 'buzzword_foster',
    pattern: /\bfoster(?:s|ed|ing)?\b/gi,
    replacement: 'build',
    action: 'Replace "foster" with "build" or "support".',
  },
  {
    code: 'buzzword_underscore',
    pattern: /\bunderscores?\b/gi,
    replacement: 'highlight',
    action: 'Replace "underscore" with "show" or "highlight".',
  },
  {
    code: 'buzzword_game_changer',
    pattern: /\bgame[- ]changer\b/gi,
    replacement: 'major shift',
    action: 'Replace "game-changer" with measurable impact.',
  },
  {
    code: 'buzzword_deep_dive',
    pattern: /\bdeep dive\b/gi,
    replacement: 'analysis',
    action: 'Replace "deep dive" with "analysis" or "review".',
  },
  {
    code: 'buzzword_delve_into',
    pattern: /\bdelve into\b/gi,
    replacement: 'examine',
    action: 'Replace "delve into" with "examine".',
  },
  {
    code: 'buzzword_delve',
    pattern: /\bdelve(?:s|d|ing)?\b/gi,
    replacement: 'look into',
    action: 'Replace "delve" with "inspect" or "look into".',
  },
  {
    code: 'buzzword_unlock_power',
    pattern: /\bunlock the (?:full )?power of\b/gi,
    replacement: 'use',
    action: 'Replace "unlock the power of" with "use".',
  },
  {
    code: 'buzzword_elevate',
    pattern: /\belevate your\b/gi,
    replacement: 'improve your',
    action: 'Replace "elevate your" with "improve your".',
  },
  {
    code: 'buzzword_cutting_edge',
    pattern: /\bcutting[- ]edge\b/gi,
    replacement: 'modern',
    action: 'Replace "cutting-edge" with "modern" or name the capability.',
  },
  {
    code: 'buzzword_tapestry',
    pattern: /\btapestry of\b/gi,
    replacement: 'mix of',
    action: 'Replace "tapestry of" with "mix of".',
  },
  {
    code: 'buzzword_fast_paced',
    pattern: /\bin today['’]s fast[- ]paced (?:world|digital landscape|environment)\b/gi,
    replacement: 'today',
    action: 'Cut filler opener "in today\'s fast-paced world".',
  },
  // Wordy fillers
  {
    code: 'filler_in_order_to',
    pattern: /\bin order to\b/gi,
    replacement: 'to',
    action: 'Replace "in order to" with "to".',
  },
  {
    code: 'filler_due_to_fact',
    pattern: /\bdue to the fact that\b/gi,
    replacement: 'because',
    action: 'Replace "due to the fact that" with "because".',
  },
  {
    code: 'filler_at_this_point',
    pattern: /\bat this point in time\b/gi,
    replacement: 'now',
    action: 'Replace "at this point in time" with "now".',
  },
  {
    code: 'filler_has_ability',
    pattern: /\bhas the ability to\b/gi,
    replacement: 'can',
    action: 'Replace "has the ability to" with "can".',
  },
  // Em-dash ban
  {
    code: 'no_em_dash',
    pattern: /(?:—|\u2014|&mdash;|&#8212;|&#x2014;)/gi,
    replacement: ', ',
    action: 'Remove em-dashes; use colons, commas, parentheses, or periods.',
  },
  // Rhetorical AI cliches
  {
    code: 'rhetorical_ai_cliches',
    pattern:
      /(?:\bThe\s+Old\s+Way\s+vs\.?\s+The\s+New\s+Way\b|\bNot\s+Just\s+[A-Za-z]+\s*[—,-]\s*It['’]s\b|\bwhat\s+[\w\s]{1,30}\s+(?:skip|skips|miss|misses|ignore|ignores|overlook|overlooks)\s+is\b|\bhere['’]s\s+the\s+thing\b|\bthe\s+real\s+question\s+is\b|\bat\s+its\s+core,)/gi,
    replacement: '',
    action: 'Rewrite rhetorical AI cliches as direct, concrete statements.',
  },
];

// Design-tell regexes (18 deterministic checks)
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const JSX_COMMENT_RE = /\{\s*\/\*[\s\S]*?\*\/\s*\}/g;
const BLOCK_COMMENT_RE = /\/\*[\s\S]*?\*\//g;

const EYEBROW_CLASS_RE =
  /(?:class|className)\s*=\s*["'`][^"'`]*\b(?:eyebrow|card-eyebrow|hero-eyebrow|section-eyebrow|kicker|kicker-pill|pre-header|sub-tracker|overline|pill-badge|status-pill|badge-pill)\b[^"'`]*["'`]/gi;
const EYEBROW_SELECTOR_RE =
  /(?<![a-zA-Z0-9_-])\.(?:eyebrow|card-eyebrow|hero-eyebrow|section-eyebrow|kicker|kicker-pill|pre-header|sub-tracker|overline|pill-badge|status-pill)\b/gi;
const TAILWIND_EYEBROW_RE =
  /class(?:Name)?\s*=\s*["'`][^"'`]*(?:\buppercase\b[^"'`]*\btracking-(?:wider|widest|\[[^\]]+\])|\btracking-(?:wider|widest|\[[^\]]+\])[^"'`]*\buppercase\b)[^"'`]*["'`]/gi;
const INLINE_EYEBROW_STYLE_RE =
  /style\s*=\s*["'][^"']*(?:text-transform\s*:\s*uppercase[^"']*letter-spacing|letter-spacing[^"']*text-transform\s*:\s*uppercase)[^"']*["']/gi;
const EYEBROW_PROP_RE = /<[A-Z][A-Za-z0-9_]*\b[^>]*\beyebrow\s*=\s*["'{]/g;
const UPPERCASE_RULE_RE = /text-transform\s*:\s*uppercase/gi;
const MECHANICAL_STEP_RE =
  /(?:\b(?:STEP|PHASE|PILLAR|STAGE)\s+0?[1-9]\b|\b0[1-9]\s*[·•—:-]\s*[A-Z])/g;
const LEFT_ACCENT_RAIL_RE =
  /(?:nth-child\(\s*3n\s*\+\s*[123]\s*\)|\bband-bar\b|border-left\s*:\s*(?:[4-9]|1\d)px\s+solid|\bborder-l-(?:4|8|\[[4-9]px\]|\[1\dpx\]))/gi;
const MID_HEADLINE_SPAN_RE =
  /(?:<h[12]\b[^>]*>[^<]*<(?:span|em)\b[^>]*style\s*=\s*["'][^"']*color\s*:|<h[12]\b[^>]*>[^<]*<(?:span|em)\b[^>]*class(?:Name)?\s*=\s*["'][^"']*(?:accent|highlight|text-(?:red|blue|indigo|purple|violet|amber|emerald|teal|cyan|orange|yellow))|poster-headline[^>]*>[\s\S]{0,240}<(?:span|em)\b)/gi;
const THREE_RULES_RE = /\bTHREE\s+[A-Z0-9_-]+\s+RULES\b/g;
const GLASSMORPHISM_RE =
  /(?:(?:-webkit-)?backdrop-filter\s*:\s*blur\s*\(|\bbackdrop-blur(?:-[a-z0-9[\]]+)?\b)/gi;
const AI_TECH_GRADIENT_RE =
  /(?:\b(?:from|via|to)-(?:indigo|violet|purple)-[3-9]00\b|(?:linear|radial)-gradient\([^)]*(?:#6366f1|#4f46e5|#7c3aed|#8b5cf6|#a855f7|#9333ea|rgba?\(\s*(?:99|79|124|139|168)\s*,)[^)]*\))/gi;
const STATUS_PING_DOT_RE =
  /<(?:span|div)\b[^>]*class(?:Name)?\s*=\s*["'`][^"'`]*\banimate-(?:ping|pulse)\b[^"'`]*\brounded-full\b[^"'`]*["'`]|<(?:span|div)\b[^>]*class(?:Name)?\s*=\s*["'`][^"'`]*\brounded-full\b[^"'`]*\banimate-(?:ping|pulse)\b[^"'`]*["'`]/gi;
const EM_DASH_RE = /(?:—|\u2014|&mdash;|&#8212;|&#x2014;)/gi;
const RHETORICAL_CLICHE_RE =
  /(?:\bThe\s+Old\s+Way\s+vs\.?\s+The\s+New\s+Way\b|\bNot\s+Just\s+[A-Za-z]+\s*[—,-]\s*It['’]s\b|\bwhat\s+[\w\s]{1,30}\s+(?:skip|skips|miss|misses|ignore|ignores|overlook|overlooks)\s+is\b|\bhere['’]s\s+the\s+thing\b|\bthe\s+real\s+question\s+is\b|\bat\s+its\s+core,)/gi;
const TRANSITION_ALL_RE = /(?:\btransition\s*:\s*all\b|\btransition-all\b)/gi;
const WILL_CHANGE_ALL_RE = /\bwill-change\s*:\s*all\b/gi;
const OUTLINE_NONE_RE = /(?:\boutline-none\b|\boutline\s*:\s*(?:none|0)\b)/gi;
const CLICKABLE_NON_SEMANTIC_RE = /<(?:div|span)\b[^>]*\bonClick\s*=/gi;
const INERT_LINK_RE = /<a\b[^>]*\bhref\s*=\s*["'](?:#|javascript:\s*void\s*\(0\))["']/gi;
const SCALE_ZERO_RE = /(?:\bscale\s*\(\s*0(?:\.0+)?\s*\)|\bscale-0\b)/gi;

const COPY_EXTENSIONS = new Set(['.md', '.mdx', '.txt', '.html', '.htm', '.jsx', '.tsx']);
const DESIGN_EXTENSIONS = new Set(['.html', '.htm', '.css', '.svg', '.tsx', '.jsx', '.mdx']);

function keepNewlines(match: string): string {
  return '\n'.repeat((match.match(/\n/g) ?? []).length);
}

function lineNumberAt(text: string, index: number): number {
  let lines = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) lines += 1;
  }
  return lines;
}

function stripCommentsPreserveLines(text: string): string {
  const withoutBlocks = text
    .replace(HTML_COMMENT_RE, keepNewlines)
    .replace(JSX_COMMENT_RE, keepNewlines)
    .replace(BLOCK_COMMENT_RE, keepNewlines);

  return withoutBlocks
    .split('\n')
    .map((line) => (line.trimStart().startsWith('//') ? '' : line))
    .join('\n');
}

function stripCodeBlocksForCopy(text: string, ext: string): string {
  let out = text;
  if (ext === '.md' || ext === '.mdx') {
    out = out.replace(/```[\s\S]*?```/g, keepNewlines);
    out = out.replace(/`[^`\n]+`/g, (m) => ' '.repeat(m.length));
  } else if (ext === '.html' || ext === '.htm') {
    out = out.replace(/<script[\s\S]*?<\/script>/gi, keepNewlines);
    out = out.replace(/<style[\s\S]*?<\/style>/gi, keepNewlines);
    out = out.replace(HTML_COMMENT_RE, keepNewlines);
  }
  return out;
}

function matchAllFresh(re: RegExp, text: string): RegExpMatchArray[] {
  const fresh = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  return Array.from(text.matchAll(fresh));
}

export function scanCopyTells(text: string, filePath = 'input.md'): QualityFinding[] {
  const ext = path.extname(filePath).toLowerCase() || '.md';
  const cleaned = stripCodeBlocksForCopy(text, ext);
  const findings: QualityFinding[] = [];

  for (const rule of COPY_TELL_RULES) {
    const matches = matchAllFresh(rule.pattern, cleaned);
    if (matches.length > 0) {
      const first = matches[0];
      findings.push({
        gate: 'copy',
        code: rule.code,
        file: filePath,
        line: lineNumberAt(cleaned, first.index ?? 0),
        count: matches.length,
        sample: first[0].trim().replace(/\s+/g, ' ').slice(0, 100),
        action: rule.action,
      });
    }
  }

  return findings;
}

export function scrubCopyText(text: string, ext = '.md'): string {
  // Preserve fenced code blocks in Markdown while scrubbing prose lines
  const lines = text.split('\n');
  let inFence = false;

  const scrubbedLines = lines.map((line) => {
    if ((ext === '.md' || ext === '.mdx') && line.trimStart().startsWith('```')) {
      inFence = !inFence;
      return line;
    }
    if (inFence) return line;

    let current = line;
    for (const rule of COPY_TELL_RULES) {
      if (rule.code === 'rhetorical_ai_cliches') continue;
      if (rule.code === 'no_em_dash') {
        current = current
          .replace(/\s+(?:—|\u2014|&mdash;|&#8212;|&#x2014;)\s+/gi, ', ')
          .replace(/(?:—|\u2014|&mdash;|&#8212;|&#x2014;)/gi, ', ');
        continue;
      }
      const re = new RegExp(rule.pattern.source, rule.pattern.flags);
      current = current.replace(re, rule.replacement);
    }
    // Tidy duplicate commas/spaces without stripping leading indentation
    const leadingMatch = current.match(/^(\s*)/);
    const leading = leadingMatch ? leadingMatch[1] : '';
    const body = current
      .slice(leading.length)
      .replace(/,\s*,+/g, ',')
      .replace(/ {2,}/g, ' ')
      .trimEnd();
    return `${leading}${body}`;
  });

  return scrubbedLines.join('\n');
}

export function scanDesignTells(
  text: string,
  filePath = 'input.html',
  options: { maxUppercaseRules?: number } = {}
): QualityFinding[] {
  const maxUppercase = options.maxUppercaseRules ?? 2;
  const cleaned = stripCommentsPreserveLines(text);
  const findings: QualityFinding[] = [];

  const add = (
    code: string,
    count: number,
    index: number,
    sample: string,
    action: string
  ): void => {
    findings.push({
      gate: 'design',
      code,
      file: filePath,
      line: lineNumberAt(cleaned, index),
      count,
      sample: sample.trim().replace(/\s+/g, ' ').slice(0, 100),
      action,
    });
  };

  // 1. Eyebrow / kicker / pill classes or selectors
  const eyebrowClass = matchAllFresh(EYEBROW_CLASS_RE, cleaned);
  const eyebrowSel = eyebrowClass.length === 0 ? matchAllFresh(EYEBROW_SELECTOR_RE, cleaned) : [];
  const eyebrowHits = eyebrowClass.length > 0 ? eyebrowClass : eyebrowSel;
  if (eyebrowHits.length > 0) {
    add(
      'eyebrow_or_kicker_class',
      eyebrowHits.length,
      eyebrowHits[0].index ?? 0,
      eyebrowHits[0][0],
      'Remove eyebrow/kicker/pill classes above headings; let sentence-case headings lead directly.'
    );
  }

  // 2. Tailwind uppercase + tracking-wider/widest outside <th>
  const twHits = matchAllFresh(TAILWIND_EYEBROW_RE, cleaned).filter((m) => {
    const idx = m.index ?? 0;
    const start = cleaned.lastIndexOf('\n', idx) + 1;
    const end = cleaned.indexOf('\n', idx + m[0].length);
    const lineStr = cleaned.slice(start, end === -1 ? cleaned.length : end);
    return !lineStr.toLowerCase().includes('<th');
  });
  if (twHits.length > 0) {
    add(
      'tailwind_uppercase_eyebrow',
      twHits.length,
      twHits[0].index ?? 0,
      twHits[0][0],
      'Remove stacked Tailwind uppercase + tracking-wider/widest eyebrow kickers.'
    );
  }

  // 3. Inline uppercase + letter-spacing eyebrows
  const inlineEb = matchAllFresh(INLINE_EYEBROW_STYLE_RE, cleaned);
  if (inlineEb.length > 0) {
    add(
      'inline_uppercase_eyebrow',
      inlineEb.length,
      inlineEb[0].index ?? 0,
      inlineEb[0][0],
      'Remove inline uppercase + letter-spacing kicker styles; use sentence-case labels.'
    );
  }

  // 4. Component eyebrow= prop
  const propEb = matchAllFresh(EYEBROW_PROP_RE, cleaned);
  if (propEb.length > 0) {
    add(
      'eyebrow_prop',
      propEb.length,
      propEb[0].index ?? 0,
      propEb[0][0],
      'Drop eyebrow= prop from hero and section components.'
    );
  }

  // 5. Excessive text-transform: uppercase rules
  const upperRules = matchAllFresh(UPPERCASE_RULE_RE, cleaned);
  if (upperRules.length > maxUppercase) {
    add(
      'excessive_uppercase_rules',
      upperRules.length,
      upperRules[0].index ?? 0,
      `${upperRules.length} text-transform: uppercase rules (max ${maxUppercase})`,
      `Cap text-transform: uppercase at ${maxUppercase} structural elements per file.`
    );
  }

  // 6. Mechanical STEP 01 / PHASE 02 / 01 · badges
  const stepHits = matchAllFresh(MECHANICAL_STEP_RE, cleaned);
  if (stepHits.length > 0) {
    add(
      'mechanical_step_or_numbered_badge',
      stepHits.length,
      stepHits[0].index ?? 0,
      stepHits[0][0],
      'Strip mechanical STEP 01 / PHASE 02 / PILLAR 1 / 01 · numbered badges.'
    );
  }

  // 7. Left-border accent rails & cycling 3n+1/2/3 stripes
  const railHits = matchAllFresh(LEFT_ACCENT_RAIL_RE, cleaned);
  if (railHits.length > 0) {
    add(
      'left_border_or_cycling_accent_rails',
      railHits.length,
      railHits[0].index ?? 0,
      railHits[0][0],
      'Remove thick left-border accent rails (>=4px / border-l-4) and cycling 3n stripes.'
    );
  }

  // 8. Mid-headline color/highlight spans
  const hlHits = matchAllFresh(MID_HEADLINE_SPAN_RE, cleaned);
  if (hlHits.length > 0) {
    add(
      'mid_headline_color_span',
      hlHits.length,
      hlHits[0].index ?? 0,
      hlHits[0][0],
      'Keep all words in a headline in one ink color; remove mid-headline colored spans.'
    );
  }

  // 9. Formulaic THREE X RULES stacks
  const threeHits = matchAllFresh(THREE_RULES_RE, cleaned);
  if (threeHits.length > 0) {
    add(
      'formulaic_three_rules_stack',
      threeHits.length,
      threeHits[0].index ?? 0,
      threeHits[0][0],
      'Replace formulaic "THREE X RULES" stacks with clear prose or diagrams.'
    );
  }

  // 10. Unearned glassmorphism
  const glassHits = matchAllFresh(GLASSMORPHISM_RE, cleaned);
  if (glassHits.length > 0) {
    add(
      'unearned_glassmorphism',
      glassHits.length,
      glassHits[0].index ?? 0,
      glassHits[0][0],
      'Remove backdrop-filter blur / backdrop-blur; use solid surfaces and hairline borders.'
    );
  }

  // 11. Generic AI tech gradients (indigo/violet/purple)
  const gradHits = matchAllFresh(AI_TECH_GRADIENT_RE, cleaned);
  if (gradHits.length > 0) {
    add(
      'generic_ai_tech_gradient',
      gradHits.length,
      gradHits[0].index ?? 0,
      gradHits[0][0],
      'Remove generic indigo/violet/purple AI gradients; use intentional solid palette tokens.'
    );
  }

  // 12. Floating decorative status/ping dots
  const pingHits = matchAllFresh(STATUS_PING_DOT_RE, cleaned);
  if (pingHits.length > 0) {
    add(
      'floating_status_ping_dot',
      pingHits.length,
      pingHits[0].index ?? 0,
      pingHits[0][0],
      'Remove decorative animate-ping / animate-pulse rounded-full status dots.'
    );
  }

  // 13a. Rendered em-dashes
  const emHits = matchAllFresh(EM_DASH_RE, cleaned);
  if (emHits.length > 0) {
    add(
      'no_em_dash',
      emHits.length,
      emHits[0].index ?? 0,
      emHits[0][0],
      'Remove em-dashes; use colons, commas, parentheses, or periods.'
    );
  }

  // 13b. Rhetorical AI cliches
  const clicheHits = matchAllFresh(RHETORICAL_CLICHE_RE, cleaned);
  if (clicheHits.length > 0) {
    add(
      'rhetorical_ai_cliches',
      clicheHits.length,
      clicheHits[0].index ?? 0,
      clicheHits[0][0],
      'Rewrite rhetorical AI cliches as plain, verifiable facts.'
    );
  }

  // 14. transition: all / transition-all
  const trHits = matchAllFresh(TRANSITION_ALL_RE, cleaned);
  if (trHits.length > 0) {
    add(
      'transition_all',
      trHits.length,
      trHits[0].index ?? 0,
      trHits[0][0],
      'Replace transition: all / transition-all with explicit properties.'
    );
  }

  // 15. will-change: all
  const wcHits = matchAllFresh(WILL_CHANGE_ALL_RE, cleaned);
  if (wcHits.length > 0) {
    add(
      'will_change_all',
      wcHits.length,
      wcHits[0].index ?? 0,
      wcHits[0][0],
      'Remove will-change: all; hint specific compositor properties only when measured.'
    );
  }

  // 16. outline-none without focus-visible replacement
  const outlineHits = matchAllFresh(OUTLINE_NONE_RE, cleaned).filter((m) => {
    const idx = m.index ?? 0;
    const start = cleaned.lastIndexOf('\n', idx) + 1;
    const end = cleaned.indexOf('\n', idx + m[0].length);
    const lineStr = cleaned.slice(start, end === -1 ? cleaned.length : end);
    return (
      !lineStr.includes('focus-visible') &&
      !lineStr.includes('focus:ring') &&
      !lineStr.includes('focus-within')
    );
  });
  if (outlineHits.length > 0) {
    add(
      'outline_none_without_focus',
      outlineHits.length,
      outlineHits[0].index ?? 0,
      outlineHits[0][0],
      'Never strip focus outlines without a visible focus-visible ring replacement.'
    );
  }

  // 17. Clickable <div onClick> / <span onClick> without role + keyboard handler
  const nonSemanticHits = matchAllFresh(CLICKABLE_NON_SEMANTIC_RE, cleaned).filter((m) => {
    const idx = m.index ?? 0;
    const tagEnd = cleaned.indexOf('>', idx);
    const tagStr = cleaned.slice(idx, tagEnd !== -1 ? tagEnd + 1 : idx + 140);
    return (
      !tagStr.includes('role=') ||
      (!tagStr.includes('onKeyDown') && !tagStr.includes('onKeyUp'))
    );
  });
  if (nonSemanticHits.length > 0) {
    add(
      'clickable_non_semantic_element',
      nonSemanticHits.length,
      nonSemanticHits[0].index ?? 0,
      nonSemanticHits[0][0],
      'Use <button> for actions or <a> for navigation instead of clickable <div>/<span>.'
    );
  }

  // 18. Inert placeholder links
  const inertHits = matchAllFresh(INERT_LINK_RE, cleaned);
  if (inertHits.length > 0) {
    add(
      'inert_placeholder_link',
      inertHits.length,
      inertHits[0].index ?? 0,
      inertHits[0][0],
      'Replace inert href="#" or javascript:void(0) links with real routes or <button>.'
    );
  }

  // 19. scale(0) / scale-0 entrances
  const scaleHits = matchAllFresh(SCALE_ZERO_RE, cleaned);
  if (scaleHits.length > 0) {
    add(
      'scale_zero_entrance',
      scaleHits.length,
      scaleHits[0].index ?? 0,
      scaleHits[0][0],
      'Avoid scale(0) / scale-0 entrances; animate from >=0.95 with opacity instead.'
    );
  }

  return findings;
}

export interface RunQualityGatesOptions {
  copy?: boolean;
  design?: boolean;
  fix?: boolean;
  maxUppercaseRules?: number;
  ignorePaths?: string[];
  baseDir?: string;
}

function collectGateFiles(targets: string[], ignorePaths: string[]): string[] {
  const ignore = new Set(ignorePaths);
  const collected: string[] = [];
  const seen = new Set<string>();

  const walk = (targetPath: string): void => {
    const resolved = path.resolve(targetPath);
    if (!fs.existsSync(resolved)) return;
    const stat = fs.statSync(resolved);
    if (stat.isFile()) {
      const ext = path.extname(resolved).toLowerCase();
      if ((COPY_EXTENSIONS.has(ext) || DESIGN_EXTENSIONS.has(ext)) && !seen.has(resolved)) {
        seen.add(resolved);
        collected.push(resolved);
      }
      return;
    }
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(resolved, { withFileTypes: true })) {
        if (ignore.has(entry.name)) continue;
        walk(path.join(resolved, entry.name));
      }
    }
  };

  for (const t of targets) {
    walk(t);
  }
  return collected.sort();
}

export function runQualityGates(
  targets: string[],
  options: RunQualityGatesOptions = {}
): QualityGateReport {
  const checkCopy = options.copy !== false;
  const checkDesign = options.design !== false;
  const applyFix = Boolean(options.fix);
  const ignorePaths = options.ignorePaths ?? [
    'node_modules',
    'dist',
    '.git',
    '.next',
    '.wis',
    'build',
  ];
  const baseDir = options.baseDir ? path.resolve(options.baseDir) : process.cwd();

  const files = collectGateFiles(targets, ignorePaths);
  const results: FileGateResult[] = [];
  let filesFixed = 0;
  let copyFindingsCount = 0;
  let designFindingsCount = 0;

  for (const absPath of files) {
    const ext = path.extname(absPath).toLowerCase();
    const displayPath = path.relative(baseDir, absPath) || path.basename(absPath);
    let content = fs.readFileSync(absPath, 'utf8');
    let fixed = false;

    if (applyFix && checkCopy && COPY_EXTENSIONS.has(ext)) {
      const preCopy = scanCopyTells(content, displayPath);
      if (preCopy.length > 0) {
        const scrubbed = scrubCopyText(content, ext);
        if (scrubbed !== content) {
          fs.writeFileSync(absPath, scrubbed, 'utf8');
          content = scrubbed;
          fixed = true;
          filesFixed += 1;
        }
      }
    }

    const fileFindings: QualityFinding[] = [];
    if (checkCopy && COPY_EXTENSIONS.has(ext)) {
      const copyHits = scanCopyTells(content, displayPath);
      copyFindingsCount += copyHits.length;
      fileFindings.push(...copyHits);
    }
    if (checkDesign && DESIGN_EXTENSIONS.has(ext)) {
      const designHits = scanDesignTells(content, displayPath, {
        maxUppercaseRules: options.maxUppercaseRules,
      });
      // Avoid duplicating no_em_dash / rhetorical_ai_cliches if already reported by copy gate
      const existingCodes = new Set(fileFindings.map((f) => f.code));
      for (const hit of designHits) {
        if (!existingCodes.has(hit.code)) {
          designFindingsCount += 1;
          fileFindings.push(hit);
        }
      }
    }

    results.push({
      file: displayPath,
      pass: fileFindings.length === 0,
      fixed,
      findings: fileFindings,
    });
  }

  const totalFindings = copyFindingsCount + designFindingsCount;
  return {
    apiVersion: 1,
    type: 'wis.quality_gate.v1',
    pass: totalFindings === 0,
    filesChecked: files.length,
    filesFixed,
    totalFindings,
    copyFindings: copyFindingsCount,
    designFindings: designFindingsCount,
    results,
  };
}
