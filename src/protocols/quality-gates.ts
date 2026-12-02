import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_GATE_IGNORE_PATHS } from '../config.js';
import { resolveRealPath, writeTextFileSafe } from '../safe-fs.js';

export type GateKind = 'copy' | 'design';

export const MAX_SCAN_FILE_BYTES = 512 * 1024; // 512 KB
export const MAX_AVG_LINE_LENGTH = 4000;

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
    pattern:
      /^(?:great question!|certainly!|of course!|here is an overview:?|here's what you need to know:?)\s*/gim,
    replacement: '',
    action: 'Remove conversational AI opener and lead directly with the point.',
  },
  {
    code: 'chatbot_closer',
    pattern:
      /(?:i hope this helps!|let me know if you'd like me to expand[^\n]{0,200}|the future looks bright[^\n]{0,200})/gi,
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
      /(?:\bThe\s+Old\s+Way\s+vs\.?\s+The\s+New\s+Way\b|\bNot\s+Just\s+[A-Za-z]{1,40}\s*[—,-]\s*It['’]s\b|\bwhat\s+[A-Za-z0-9_]+(?:\s+[A-Za-z0-9_]+){0,5}\s+(?:skip|skips|miss|misses|ignore|ignores|overlook|overlooks)\s+is\b|\bhere['’]s\s+the\s+thing\b|\bthe\s+real\s+question\s+is\b|\bat\s+its\s+core,)/gi,
    replacement: '',
    action: 'Rewrite rhetorical AI cliches as direct, concrete statements.',
  },
];

// Design-tell regexes (20 deterministic checks with bounded quantifiers to prevent ReDoS)
const EYEBROW_CLASS_RE =
  /(?:class|className)\s*=\s*["'`][^"'`]{0,300}\b(?:eyebrow|card-eyebrow|hero-eyebrow|section-eyebrow|kicker|kicker-pill|pre-header|sub-tracker|overline|pill-badge|status-pill|badge-pill)\b[^"'`]{0,300}["'`]/gi;
const EYEBROW_SELECTOR_RE =
  /(?<![a-zA-Z0-9_-])\.(?:eyebrow|card-eyebrow|hero-eyebrow|section-eyebrow|kicker|kicker-pill|pre-header|sub-tracker|overline|pill-badge|status-pill)\b/gi;
const TAILWIND_EYEBROW_RE =
  /class(?:Name)?\s*=\s*["'`][^"'`]{0,300}(?:\buppercase\b[^"'`]{0,300}\btracking-(?:wider|widest|\[[^\]]{1,40}\])|\btracking-(?:wider|widest|\[[^\]]{1,40}\])[^"'`]{0,300}\buppercase\b)[^"'`]{0,300}["'`]/gi;
const INLINE_EYEBROW_STYLE_RE =
  /style\s*=\s*["'][^"']{0,300}(?:text-transform\s*:\s*uppercase[^"']{0,300}letter-spacing|letter-spacing[^"']{0,300}text-transform\s*:\s*uppercase)[^"']{0,300}["']/gi;
const EYEBROW_PROP_RE = /<[A-Z][A-Za-z0-9_]{0,80}\b[^>]{0,300}\beyebrow\s*=\s*["'{]/g;
const UPPERCASE_RULE_RE = /text-transform\s*:\s*uppercase/gi;
const MECHANICAL_STEP_RE =
  /(?:\b(?:STEP|PHASE|PILLAR|STAGE)\s+0?[1-9]\b|\b0[1-9]\s*[·•—:-]\s*[A-Z])/g;
const LEFT_ACCENT_RAIL_RE =
  /(?:nth-child\(\s*3n\s*\+\s*[123]\s*\)|\bband-bar\b|border-left\s*:\s*(?:[4-9]|1\d)px\s+solid|\bborder-l-(?:4|8|\[[4-9]px\]|\[1\dpx\]))/gi;
const MID_HEADLINE_SPAN_RE =
  /(?:<h[12]\b[^>]{0,200}>[^<]{0,300}<(?:span|em)\b[^>]{0,200}style\s*=\s*["'][^"']{0,200}color\s*:|<h[12]\b[^>]{0,200}>[^<]{0,300}<(?:span|em)\b[^>]{0,200}class(?:Name)?\s*=\s*["'][^"']{0,200}(?:accent|highlight|text-(?:red|blue|indigo|purple|violet|amber|emerald|teal|cyan|orange|yellow))|poster-headline[^>]{0,200}>[\s\S]{0,240}<(?:span|em)\b)/gi;
const THREE_RULES_RE = /\bTHREE\s+[A-Z0-9_-]{1,40}\s+RULES\b/g;
const GLASSMORPHISM_RE =
  /(?:(?:-webkit-)?backdrop-filter\s*:\s*blur\s*\(|\bbackdrop-blur(?:-[a-z0-9[\]]{1,24})?\b)/gi;
const AI_TECH_GRADIENT_RE =
  /(?:\b(?:from|via|to)-(?:indigo|violet|purple)-[3-9]00\b|(?:linear|radial)-gradient\([^)]{0,300}(?:#6366f1|#4f46e5|#7c3aed|#8b5cf6|#a855f7|#9333ea|rgba?\(\s*(?:99|79|124|139|168)\s*,)[^)]{0,300}\))/gi;
const STATUS_PING_DOT_RE =
  /<(?:span|div)\b[^>]{0,200}class(?:Name)?\s*=\s*["'`][^"'`]{0,300}\banimate-(?:ping|pulse)\b[^"'`]{0,300}\brounded-full\b[^"'`]{0,300}["'`]|<(?:span|div)\b[^>]{0,200}class(?:Name)?\s*=\s*["'`][^"'`]{0,300}\brounded-full\b[^"'`]{0,300}\banimate-(?:ping|pulse)\b[^"'`]{0,300}["'`]/gi;
const EM_DASH_RE = /(?:—|\u2014|&mdash;|&#8212;|&#x2014;)/gi;
const RHETORICAL_CLICHE_RE =
  /(?:\bThe\s+Old\s+Way\s+vs\.?\s+The\s+New\s+Way\b|\bNot\s+Just\s+[A-Za-z]{1,40}\s*[—,-]\s*It['’]s\b|\bwhat\s+[A-Za-z0-9_]+(?:\s+[A-Za-z0-9_]+){0,5}\s+(?:skip|skips|miss|misses|ignore|ignores|overlook|overlooks)\s+is\b|\bhere['’]s\s+the\s+thing\b|\bthe\s+real\s+question\s+is\b|\bat\s+its\s+core,)/gi;
const TRANSITION_ALL_RE = /(?:\btransition\s*:\s*all\b|\btransition-all\b)/gi;
const WILL_CHANGE_ALL_RE = /\bwill-change\s*:\s*all\b/gi;
const OUTLINE_NONE_RE = /(?:\boutline-none\b|\boutline\s*:\s*(?:none|0)\b)/gi;
// React onClick, Svelte on:click (with |modifiers), and Vue @click / v-on:click (with .modifiers)
const CLICKABLE_NON_SEMANTIC_RE =
  /<(?:div|span)\b[^>]{0,300}?(?:\bon:?click(?:\|[a-z|]{1,60})?|@click(?:\.[a-z.]{1,60})?|\bv-on:click(?:\.[a-z.]{1,60})?)\s*=/gi;
const KEYBOARD_HANDLER_RE = /(?:\bon:?key(?:down|up|press)|@key(?:down|up|press)|\bv-on:key(?:down|up|press))/i;
const INERT_LINK_RE = /<a\b[^>]{0,300}\bhref\s*=\s*["'](?:#|javascript:\s*void\s*\(0\))["']/gi;
const SCALE_ZERO_RE = /(?:\bscale\s*\(\s*0(?:\.0+)?\s*\)|\bscale-0\b)/gi;

const COPY_EXTENSIONS = new Set([
  '.md',
  '.mdx',
  '.txt',
  '.html',
  '.htm',
  '.jsx',
  '.tsx',
  '.astro',
  '.svelte',
  '.svx',
  '.vue',
]);
const DESIGN_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.css',
  '.svg',
  '.tsx',
  '.jsx',
  '.mdx',
  '.astro',
  '.svelte',
  '.svx',
  '.vue',
]);
const FIXABLE_PROSE_EXTENSIONS = new Set(['.md', '.mdx', '.txt']);
// Single-file components: script and style blocks hold code, the rest is rendered markup
const MARKUP_COMPONENT_EXTENSIONS = new Set(['.html', '.htm', '.astro', '.svelte', '.vue']);

function isMinifiedText(text: string): boolean {
  if (text.length <= MAX_AVG_LINE_LENGTH) return false;
  const lineCount = (text.match(/\n/g)?.length ?? 0) + 1;
  return text.length / lineCount > MAX_AVG_LINE_LENGTH;
}

function lineNumberAt(text: string, index: number): number {
  let lines = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) lines += 1;
  }
  return lines;
}

function preserveOnlyNewlines(segment: string): string {
  let count = 0;
  for (let i = 0; i < segment.length; i += 1) {
    if (segment.charCodeAt(i) === 10) count += 1;
  }
  return '\n'.repeat(count);
}

// Linear-time O(N) delimited block stripper (immune to ReDoS on unclosed tokens)
function stripDelimitedPreserveLines(text: string, open: string, close: string): string {
  let out = '';
  let pos = 0;
  while (pos < text.length) {
    const start = text.indexOf(open, pos);
    if (start === -1) {
      out += text.slice(pos);
      break;
    }
    const end = text.indexOf(close, start + open.length);
    if (end === -1) {
      out += text.slice(pos);
      break;
    }
    out += text.slice(pos, start);
    out += preserveOnlyNewlines(text.slice(start, end + close.length));
    pos = end + close.length;
  }
  return out;
}

function stripHtmlTagBlockPreserveLines(text: string, tagName: string): string {
  const lower = text.toLowerCase();
  const openPrefix = `<${tagName}`;
  const closeToken = `</${tagName}>`;
  let out = '';
  let pos = 0;
  while (pos < text.length) {
    const start = lower.indexOf(openPrefix, pos);
    if (start === -1) {
      out += text.slice(pos);
      break;
    }
    const openEnd = lower.indexOf('>', start + openPrefix.length);
    if (openEnd === -1) {
      out += text.slice(pos);
      break;
    }
    const closeIdx = lower.indexOf(closeToken, openEnd + 1);
    if (closeIdx === -1) {
      out += text.slice(pos);
      break;
    }
    out += text.slice(pos, start);
    out += preserveOnlyNewlines(text.slice(start, closeIdx + closeToken.length));
    pos = closeIdx + closeToken.length;
  }
  return out;
}

function stripCommentsPreserveLines(text: string): string {
  let out = stripDelimitedPreserveLines(text, '<!--', '-->');
  out = stripDelimitedPreserveLines(out, '{/*', '*/}');
  out = stripDelimitedPreserveLines(out, '/*', '*/');

  return out
    .split('\n')
    .map((line) => (line.trimStart().startsWith('//') ? '' : line))
    .join('\n');
}

interface InlineSpan {
  protected: boolean;
  text: string;
}

// Linear-time O(N) inline tokenizer for Markdown/text prose lines.
// Protects inline `code`, HTML tags & attributes, Markdown link destinations ](url), and raw http(s):// URLs.
function splitInlineProtectedSpans(line: string): InlineSpan[] {
  const spans: InlineSpan[] = [];
  let proseStart = 0;
  let i = 0;

  const flushProse = (end: number): void => {
    if (end > proseStart) {
      spans.push({ protected: false, text: line.slice(proseStart, end) });
    }
  };

  while (i < line.length) {
    const ch = line[i];

    // 1. Inline code span (`...` or ``...``) — bounded scan to stay strictly O(N)
    if (ch === '`') {
      let tickCount = 0;
      while (i + tickCount < line.length && line[i + tickCount] === '`') {
        tickCount += 1;
      }
      const closer = '`'.repeat(tickCount);
      const searchWindow = line.slice(i + tickCount, i + tickCount + 500);
      const relClose = searchWindow.indexOf(closer);
      if (relClose !== -1) {
        flushProse(i);
        const end = i + tickCount + relClose + tickCount;
        spans.push({ protected: true, text: line.slice(i, end) });
        i = end;
        proseStart = i;
        continue;
      }
      i += tickCount;
      continue;
    }

    // 2. HTML tags (<tag attr="...">, </tag>) or autolinks (<https://...>) — bounded O(1) lookahead
    if (ch === '<') {
      const head = line.slice(i, i + 40);
      if (/^<(?:\/?[A-Za-z][A-Za-z0-9-]*(?=[\s/>])|https?:\/\/)/i.test(head)) {
        const limit = Math.min(line.length, i + 500);
        let j = i + 1;
        let quote: string | null = null;
        while (j < limit) {
          const c = line[j];
          if (quote) {
            if (c === quote) quote = null;
          } else if (c === '"' || c === "'") {
            quote = c;
          } else if (c === '<') {
            // Unclosed tag before next '<'
            j = limit;
            break;
          } else if (c === '>') {
            break;
          }
          j += 1;
        }
        if (j < limit && line[j] === '>') {
          flushProse(i);
          const end = j + 1;
          spans.push({ protected: true, text: line.slice(i, end) });
          i = end;
          proseStart = i;
          continue;
        }
      }
    }

    // 3. Markdown link/image destination: ](url "optional title") — bounded scan
    if (ch === ']' && line[i + 1] === '(') {
      const limit = Math.min(line.length, i + 500);
      let j = i + 2;
      let depth = 1;
      while (j < limit && depth > 0) {
        if (line[j] === '\\' && j + 1 < limit) {
          j += 2;
          continue;
        }
        if (line[j] === '(') depth += 1;
        else if (line[j] === ')') depth -= 1;
        j += 1;
      }
      if (depth === 0) {
        flushProse(i);
        spans.push({ protected: true, text: line.slice(i, j) });
        i = j;
        proseStart = i;
        continue;
      }
    }

    // 4. Raw http(s):// URLs
    if (
      (ch === 'h' || ch === 'H') &&
      (i === 0 || !/[A-Za-z0-9_]/.test(line[i - 1])) &&
      /^https?:\/\//i.test(line.slice(i, i + 8))
    ) {
      const limit = Math.min(line.length, i + 500);
      let j = i;
      while (j < limit && !/[\s<>()[\]"'`]/.test(line[j])) {
        j += 1;
      }
      // Don't swallow trailing sentence punctuation like period or comma
      while (j > i && /[.,;:!?]/.test(line[j - 1])) {
        j -= 1;
      }
      if (j > i + 8) {
        flushProse(i);
        spans.push({ protected: true, text: line.slice(i, j) });
        i = j;
        proseStart = i;
        continue;
      }
    }

    i += 1;
  }

  flushProse(line.length);
  return spans;
}

function isFenceLine(line: string): { char: '`' | '~'; count: number } | null {
  const trimmed = line.trimStart();
  const match = trimmed.match(/^(`{3,}|~{3,})/);
  if (!match) return null;
  const seq = match[1];
  return { char: seq[0] as '`' | '~', count: seq.length };
}

function isReferenceLinkDefLine(line: string): boolean {
  return /^ {0,3}\[[^\]]{1,200}\]:\s*\S+/.test(line);
}

function isIndentedCodeLine(line: string, prevWasList: boolean): boolean {
  if (!line.trim()) return false;
  if (prevWasList) return false;
  return /^(?: {4,}|\t)/.test(line);
}

function isListLine(line: string): boolean {
  return /^\s*(?:[-*+]|\d+[.)])\s+/.test(line);
}

// Blanks the leading `---` component-script fence of an .astro file while keeping line numbers
function stripAstroFrontmatterPreserveLines(text: string): string {
  const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?=\r?\n|$)/.exec(text);
  if (!match) return text;
  return `${preserveOnlyNewlines(match[0])}${text.slice(match[0].length)}`;
}

function stripCodeBlocksForCopy(text: string, ext: string): string {
  if (MARKUP_COMPONENT_EXTENSIONS.has(ext)) {
    let out = ext === '.astro' ? stripAstroFrontmatterPreserveLines(text) : text;
    out = stripHtmlTagBlockPreserveLines(out, 'script');
    out = stripHtmlTagBlockPreserveLines(out, 'style');
    out = stripDelimitedPreserveLines(out, '<!--', '-->');
    return out;
  }

  let source = text;
  if (ext === '.svx') {
    // mdsvex: Markdown prose plus Svelte script/style blocks
    source = stripHtmlTagBlockPreserveLines(source, 'script');
    source = stripHtmlTagBlockPreserveLines(source, 'style');
  } else if (!FIXABLE_PROSE_EXTENSIONS.has(ext)) {
    return text;
  }

  const lines = source.split('\n');
  const outLines: string[] = [];
  let inFrontmatter = false;
  let fence: { char: '`' | '~'; count: number } | null = null;
  let prevWasList = false;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const trimmed = line.trim();

    // YAML frontmatter at top of file
    if (idx === 0 && trimmed === '---') {
      inFrontmatter = true;
      outLines.push('');
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === '---' || trimmed === '...') {
        inFrontmatter = false;
      }
      outLines.push('');
      continue;
    }

    // Fenced code blocks (``` or ~~~)
    const fenceMarker = isFenceLine(line);
    if (fence) {
      if (
        fenceMarker &&
        fenceMarker.char === fence.char &&
        fenceMarker.count >= fence.count &&
        trimmed.replace(/[`~]/g, '') === ''
      ) {
        fence = null;
      }
      outLines.push('');
      continue;
    }
    if (fenceMarker) {
      fence = fenceMarker;
      outLines.push('');
      continue;
    }

    // Indented code blocks & reference link definitions
    if (isIndentedCodeLine(line, prevWasList) || isReferenceLinkDefLine(line)) {
      outLines.push('');
      continue;
    }

    if (trimmed.length > 0) {
      prevWasList = isListLine(line);
    } else {
      prevWasList = false;
    }

    // Replace protected inline spans with equal-length spaces so line/column offsets stay intact
    const spans = splitInlineProtectedSpans(line);
    outLines.push(
      spans.map((s) => (s.protected ? ' '.repeat(s.text.length) : s.text)).join('')
    );
  }

  return outLines.join('\n');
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

function applyMatchCase(matched: string, replacement: string): string {
  if (!replacement) return replacement;
  const trimmed = matched.trimStart();
  if (!trimmed) return replacement;
  const letters = trimmed.replace(/[^A-Za-z]/g, '');
  if (letters.length > 1 && letters === letters.toUpperCase()) {
    return replacement.toUpperCase();
  }
  const firstChar = trimmed[0];
  if (firstChar >= 'A' && firstChar <= 'Z') {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

function scrubProseSegment(segment: string, isLineStart: boolean): string {
  let current = segment;
  let removedOpener = false;

  for (const rule of COPY_TELL_RULES) {
    if (rule.code === 'rhetorical_ai_cliches') continue;
    if (rule.code === 'chatbot_opener' && !isLineStart) continue;
    if (rule.code === 'no_em_dash') {
      current = current
        .replace(/\s+(?:—|\u2014|&mdash;|&#8212;|&#x2014;)\s+/gi, ', ')
        .replace(/(?:—|\u2014|&mdash;|&#8212;|&#x2014;)/gi, ', ');
      continue;
    }

    const re = new RegExp(rule.pattern.source, rule.pattern.flags);
    current = current.replace(re, (match) => {
      if (rule.code === 'chatbot_opener') {
        removedOpener = true;
        return '';
      }
      return applyMatchCase(match, rule.replacement);
    });
  }

  if (removedOpener) {
    current = current.replace(/^(\s*)([a-z])/, (_m, ws: string, ch: string) => `${ws}${ch.toUpperCase()}`);
  }

  const leadingMatch = current.match(/^(\s*)/);
  const leading = leadingMatch ? leadingMatch[1] : '';
  const trailingMatch = current.match(/(\s*)$/);
  const trailing = trailingMatch ? trailingMatch[1] : '';
  const core = current
    .slice(leading.length, current.length - trailing.length)
    .replace(/,\s*,+/g, ',')
    .replace(/ {2,}/g, ' ');
  return `${leading}${core}${trailing}`;
}

export function scrubCopyText(text: string, ext = '.md'): string {
  const normalizedExt = ext.toLowerCase();
  if (!FIXABLE_PROSE_EXTENSIONS.has(normalizedExt)) {
    return text;
  }

  const lines = text.split('\n');
  let inFrontmatter = false;
  let fence: { char: '`' | '~'; count: number } | null = null;
  let prevWasList = false;

  const scrubbedLines = lines.map((line, idx) => {
    const trimmed = line.trim();

    // Skip YAML frontmatter
    if (idx === 0 && trimmed === '---') {
      inFrontmatter = true;
      return line;
    }
    if (inFrontmatter) {
      if (trimmed === '---' || trimmed === '...') {
        inFrontmatter = false;
      }
      return line;
    }

    // Skip fenced code blocks (``` and ~~~)
    const fenceMarker = isFenceLine(line);
    if (fence) {
      if (
        fenceMarker &&
        fenceMarker.char === fence.char &&
        fenceMarker.count >= fence.count &&
        trimmed.replace(/[`~]/g, '') === ''
      ) {
        fence = null;
      }
      return line;
    }
    if (fenceMarker) {
      fence = fenceMarker;
      return line;
    }

    // Skip indented code blocks and reference link definitions
    if (isIndentedCodeLine(line, prevWasList) || isReferenceLinkDefLine(line)) {
      return line;
    }

    if (trimmed.length > 0) {
      prevWasList = isListLine(line);
    } else {
      prevWasList = false;
    }

    // Keep the original line ending (CRLF) and trailing whitespace (Markdown hard breaks) intact
    const eol = line.endsWith('\r') ? '\r' : '';
    const body = eol ? line.slice(0, -1) : line;
    const spans = splitInlineProtectedSpans(body);
    const rebuilt = spans
      .map((span, spanIdx) =>
        span.protected ? span.text : scrubProseSegment(span.text, spanIdx === 0)
      )
      .join('');

    if (rebuilt === body) return line;
    const originalTrailing = /[ \t]*$/.exec(body)?.[0] ?? '';
    return `${rebuilt.replace(/[ \t]+$/, '')}${originalTrailing}${eol}`;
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
    return !tagStr.includes('role=') || !KEYBOARD_HANDLER_RE.test(tagStr);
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
  /**
   * When set, files and directories whose real path (after following symlinks)
   * lands outside this directory are skipped instead of read.
   */
  containRoot?: string;
}

export function getDefaultGateTargets(rootDir: string): string[] {
  return [path.resolve(rootDir)];
}

interface CollectedGateFile {
  path: string;
  /** True when the file was reached through a symbolic link (file or any parent below the target). */
  viaSymlink: boolean;
}

function collectGateFiles(
  targets: string[],
  ignorePaths: string[],
  containRoot?: string
): CollectedGateFile[] {
  const ignore = new Set(ignorePaths);
  const collected: CollectedGateFile[] = [];
  // real path -> index in `collected`, so a direct visit can replace an earlier symlink alias
  const seenRealFiles = new Map<string, number>();
  const seenRealDirs = new Set<string>();
  const realContainRoot = containRoot ? resolveRealPath(containRoot) : null;

  const isContained = (real: string): boolean => {
    if (!realContainRoot) return true;
    const rel = path.relative(realContainRoot, real);
    return !rel.startsWith('..') && !path.isAbsolute(rel);
  };

  const walk = (targetPath: string, viaSymlink: boolean): void => {
    const resolved = path.resolve(targetPath);
    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(resolved);
    } catch {
      return;
    }

    let real: string;
    let stat: fs.Stats;
    try {
      real = fs.realpathSync(resolved);
      stat = lstat.isSymbolicLink() ? fs.statSync(real) : lstat;
    } catch {
      // Broken symlink or unreadable target
      return;
    }
    if (!isContained(real)) return;
    const reachedViaSymlink = viaSymlink || lstat.isSymbolicLink();

    if (stat.isFile()) {
      if (stat.size > MAX_SCAN_FILE_BYTES) return;
      const ext = path.extname(resolved).toLowerCase();
      if (COPY_EXTENSIONS.has(ext) || DESIGN_EXTENSIONS.has(ext)) {
        const existingIdx = seenRealFiles.get(real);
        if (existingIdx === undefined) {
          seenRealFiles.set(real, collected.length);
          collected.push({ path: resolved, viaSymlink: reachedViaSymlink });
        } else if (collected[existingIdx].viaSymlink && !reachedViaSymlink) {
          // Prefer the real file over its alias so --fix can still apply to it
          collected[existingIdx] = { path: resolved, viaSymlink: false };
        }
      }
      return;
    }

    if (stat.isDirectory()) {
      if (seenRealDirs.has(real)) return;
      seenRealDirs.add(real);
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(resolved, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (ignore.has(entry.name)) continue;
        walk(path.join(resolved, entry.name), reachedViaSymlink);
      }
    }
  };

  for (const t of targets) {
    walk(t, false);
  }
  return collected.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function runQualityGates(
  targets: string[],
  options: RunQualityGatesOptions = {}
): QualityGateReport {
  const checkCopy = options.copy !== false;
  const checkDesign = options.design !== false;
  const applyFix = Boolean(options.fix);
  const ignorePaths = options.ignorePaths ?? DEFAULT_GATE_IGNORE_PATHS;
  const baseDir = options.baseDir ? path.resolve(options.baseDir) : process.cwd();

  const files = collectGateFiles(targets, ignorePaths, options.containRoot);
  const results: FileGateResult[] = [];
  let filesFixed = 0;
  let copyFindingsCount = 0;
  let designFindingsCount = 0;

  for (const { path: absPath, viaSymlink } of files) {
    const ext = path.extname(absPath).toLowerCase();
    const displayPath = path.relative(baseDir, absPath) || path.basename(absPath);
    let content = fs.readFileSync(absPath, 'utf8');
    if (isMinifiedText(content)) {
      continue;
    }

    let fixed = false;

    // Safe prose-only --fix: strictly .md, .mdx, .txt (never rewrite code/markup files),
    // and never through a symbolic link, whose real target may live outside the project.
    if (applyFix && checkCopy && !viaSymlink && FIXABLE_PROSE_EXTENSIONS.has(ext)) {
      const preCopy = scanCopyTells(content, displayPath);
      if (preCopy.length > 0) {
        const scrubbed = scrubCopyText(content, ext);
        if (scrubbed !== content) {
          writeTextFileSafe(absPath, scrubbed);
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
    filesChecked: results.length,
    filesFixed,
    totalFindings,
    copyFindings: copyFindingsCount,
    designFindings: designFindingsCount,
    results,
  };
}
