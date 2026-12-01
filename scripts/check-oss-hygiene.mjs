#!/usr/bin/env node
/**
 * Automated open-source hygiene scanner for WIS.
 * Fails closed (exit 1) if any tracked or workspace file contains:
 *   - Secret/token patterns (API keys, private keys, service-account JSON)
 *   - Hardcoded local user home directory paths (macOS, Linux, Windows, dotdirs)
 *   - Optional extra denylist terms loaded from WIS_HYGIENE_EXTRA_DENYLIST
 *     or a gitignored .hygiene-denylist.local file.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const IGNORE_DIRS = new Set(['node_modules', 'dist', '.git', '.wis', '.next', 'coverage']);
const IGNORE_FILES = new Set(['package-lock.json', '.hygiene-denylist.local']);
const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.pdf',
  '.zip',
  '.woff',
  '.woff2',
]);

// Construct regex patterns without embedding raw trigger literals in source
const SECRET_RULES = [
  {
    code: 'private_key_block',
    re: new RegExp('-----BEGIN ' + '(?:RSA |EC |OPENSSH )?PRIVATE KEY-----'),
    message: 'Private key material detected.',
  },
  {
    code: 'anthropic_or_openai_key',
    re: new RegExp('\\b(?:' + 'sk' + '-ant-[A-Za-z0-9_-]{16,}|' + 'sk' + '-[A-Za-z0-9]{20,})\\b'),
    message: 'API secret key pattern detected.',
  },
  {
    code: 'github_token',
    re: new RegExp('\\b(?:' + 'ghp' + '_|' + 'gho' + '_|' + 'github_pat' + '_)[A-Za-z0-9_]{20,}\\b'),
    message: 'GitHub access token pattern detected.',
  },
  {
    code: 'google_api_key',
    re: new RegExp('\\b' + 'AIza' + '[0-9A-Za-z_-]{30,}\\b'),
    message: 'Google API key pattern detected.',
  },
  {
    code: 'aws_access_key',
    re: new RegExp('\\b' + 'AKIA' + '[0-9A-Z]{16}\\b'),
    message: 'AWS access key ID detected.',
  },
  {
    code: 'slack_token',
    re: new RegExp('\\b' + 'xox' + '[baprs]-[0-9A-Za-z-]{16,}\\b'),
    message: 'Slack token pattern detected.',
  },
  {
    code: 'gcp_service_account_json',
    re: /"type"\s*:\s*"service_account"/,
    message: 'Service-account JSON credential payload detected.',
  },
];

const LOCAL_PATH_RULES = [
  {
    code: 'macos_home_path',
    re: new RegExp('/' + 'Users/[A-Za-z0-9._-]+/'),
    message: 'Hardcoded macOS user home path detected.',
  },
  {
    code: 'linux_home_path',
    re: new RegExp('/' + 'home/[A-Za-z0-9._-]+/'),
    message: 'Hardcoded Linux user home path detected.',
  },
  {
    code: 'windows_home_path',
    re: new RegExp('C:\\\\' + 'Users\\\\[A-Za-z0-9._-]+\\\\'),
    message: 'Hardcoded Windows user home path detected.',
  },
  {
    code: 'tilde_private_dotdir',
    re: new RegExp('~/' + '\\.(?:ssh|aws|gnupg|config)/'),
    message: 'Private home dot-directory path detected.',
  },
];

function loadExtraDenylist() {
  const terms = [];
  const envVal = process.env.WIS_HYGIENE_EXTRA_DENYLIST;
  if (envVal) {
    for (const part of envVal.split(',')) {
      const t = part.trim();
      if (t) terms.push(t);
    }
  }
  const localFile = path.join(ROOT, '.hygiene-denylist.local');
  if (fs.existsSync(localFile)) {
    for (const line of fs.readFileSync(localFile, 'utf8').split(/\r?\n/)) {
      const t = line.trim();
      if (t && !t.startsWith('#')) terms.push(t);
    }
  }
  return terms;
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (IGNORE_DIRS.has(entry.name)) continue;
      walk(path.join(dir, entry.name), out);
    } else if (entry.isFile()) {
      if (IGNORE_FILES.has(entry.name)) continue;
      if (BINARY_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

function lineNumberAt(text, idx) {
  let line = 1;
  for (let i = 0; i < idx; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

const files = walk(ROOT).sort();
const extraTerms = loadExtraDenylist();
const findings = [];

for (const abs of files) {
  const rel = path.relative(ROOT, abs);
  const content = fs.readFileSync(abs, 'utf8');

  for (const rule of [...SECRET_RULES, ...LOCAL_PATH_RULES]) {
    const match = rule.re.exec(content);
    if (match) {
      findings.push({
        file: rel,
        line: lineNumberAt(content, match.index),
        code: rule.code,
        message: rule.message,
      });
    }
  }

  for (const term of extraTerms) {
    const idx = content.toLowerCase().indexOf(term.toLowerCase());
    if (idx !== -1) {
      findings.push({
        file: rel,
        line: lineNumberAt(content, idx),
        code: 'extra_denylist_match',
        message: `Matched configured denylist term (${term.length} chars).`,
      });
    }
  }
}

if (findings.length === 0) {
  console.log(`PASS [OSS Hygiene]: scanned ${files.length} file(s), 0 findings.`);
  process.exit(0);
}

console.error(`FAIL [OSS Hygiene]: ${findings.length} finding(s) across ${files.length} file(s):`);
for (const f of findings) {
  console.error(`  - ${f.file}:${f.line} [${f.code}] ${f.message}`);
}
process.exit(1);
