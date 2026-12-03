import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStarterConfig, describeSiteUrlProblem, loadConfig } from './config.js';
import { createConnectors } from './connectors/index.js';
import { appendReceipt, createLaneResult, getLedgerPath, readReceipts } from './contracts.js';
import { startMcpStdioServer } from './mcp-server.js';
import { writeTextFileSafe, type SafeWriteOptions } from './safe-fs.js';
import { auditAeoSubstrate, initAeoSubstrate, writeSitemapXml } from './protocols/aeo-geo.js';
import { writeDashboardHtml } from './protocols/dashboard.js';
import {
  getDefaultGateTargets,
  runQualityGates,
  type QualityGateReport,
} from './protocols/quality-gates.js';
import { runSeoAudit } from './protocols/seo-audit.js';
import { discoverTopicOpportunities } from './protocols/topics.js';
import { verifyLiveSite } from './protocols/verify.js';
import { WIS_VERSION } from './version.js';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
  errors: string[];
}

const VALUE_FLAGS = new Set([
  'dir',
  'config',
  'name',
  'url',
  'gsc',
  'limit',
  'ledger',
  'public',
  'routes',
  'out',
  'complete',
  'dismiss',
  'user-agent',
  'soft-404-path',
  'compare-crawlers',
]);

const BOOLEAN_FLAGS = new Set([
  'help',
  'version',
  'json',
  'record',
  'no-record',
  'force',
  'claude',
  'fix',
  'staged',
  'copy-only',
  'design-only',
  'dry-run',
  'with-sitemap',
  'no-soft-404',
  'no-canonical-check',
  'compare-ua',
]);

function parseCliArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const errors: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      const key = eq !== -1 ? token.slice(2, eq) : token.slice(2);
      if (VALUE_FLAGS.has(key)) {
        if (eq !== -1) {
          flags[key] = token.slice(eq + 1);
        } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
          flags[key] = argv[i + 1];
          i += 1;
        } else {
          errors.push(`Option --${key} requires a value.`);
          continue;
        }
        if (typeof flags[key] === 'string' && !(flags[key] as string).trim()) {
          errors.push(`Option --${key} requires a value.`);
        }
      } else if (BOOLEAN_FLAGS.has(key)) {
        if (eq !== -1) {
          errors.push(`Option --${key} does not take a value.`);
        } else {
          flags[key] = true;
        }
      } else {
        // A typo such as --stagd must never silently widen or skip a fail-closed check
        errors.push(`Unknown option: --${key}`);
      }
    } else if (token === '-h') {
      flags.help = true;
    } else if (token === '-v') {
      flags.version = true;
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags, errors };
}

function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const val = flags[key];
  return typeof val === 'string' && val.trim() ? val.trim() : undefined;
}

function parseCsvFlagList(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const items = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function printHelp(): void {
  console.log(`WIS (Website Intelligence Sentinel) CLI v${WIS_VERSION}

Usage:
  wis <command> [options]

Commands:
  init       Create wis.config.json (add --claude to install Claude Code commands, CLAUDE.md, and .mcp.json)
  audit      Run technical SEO + AEO/GEO substrate audit on a local site repository
  topics     Discover prioritized content and SEO topic opportunities
  gate       Run fail-closed anti-AI copy gate (34+ tells) and design-tells gate (20 checks)
  aeo-init   Generate public/llms.txt, public/llms-full.txt, and train-vs-cite robots.txt
  sitemap    Generate public/sitemap.xml from discovered routes and canonical URLs
  verify     Verify a live or preview URL and record an honest LaneResultV1 receipt
  dashboard  Generate a self-contained static HTML dashboard (wis-dashboard.html)
  mcp        Start the JSON-RPC 2.0 stdio MCP server for Claude Code, Cursor, or Claude Desktop

Common options:
  --dir <path>      Target site directory (default: current directory)
  --config <path>   Explicit path to wis.config.json
  --json            Emit machine-readable JSON output
  --record          Append a LaneResultV1 receipt to .wis/receipts.jsonl (audit, topics, gate)
  --help, -h        Show help
  --version, -v     Show version

Command options:
  init       --name <site name> --url <site url> --claude --force
  topics     --gsc <csv> --limit <n> --ledger <path> --complete <slug[,slug]> --dismiss <slug[,slug]>
  gate       [paths...] --fix --staged --copy-only --design-only
  aeo-init   --public <dir> --with-sitemap --force --dry-run
  sitemap    --public <dir> --force --dry-run
  verify     [url] --url <url> --routes </a,/b> --user-agent <ua> --compare-ua --compare-crawlers <a,b> --soft-404-path </path> --no-soft-404 --no-canonical-check --no-record
  dashboard  --gsc <csv> --out <file.html>

Exit codes: 0 success, 1 failed gate, failed verification, or runtime error, 2 usage error.
`);
}

function parsePositiveIntFlag(raw: string | undefined, flagName: string): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw) || Number(raw) < 1) {
    throw new Error(`Option --${flagName} must be a positive integer.`);
  }
  return Number(raw);
}

// `wis init` files stay inside the target directory; in-project symlinks such as
// CLAUDE.md -> AGENTS.md are honored, links that leave the directory are refused.
function initWriteOptions(targetDir: string): SafeWriteOptions {
  return { rootDir: targetDir, followSymlinksInsideRoot: true };
}

function ensureGitignoreEntries(
  targetDir: string,
  entries: string[]
): 'created' | 'updated' | 'unchanged' {
  const gitignorePath = path.join(targetDir, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    writeTextFileSafe(
      gitignorePath,
      `# WIS local state and generated dashboard\n${entries.join('\n')}\n`,
      initWriteOptions(targetDir)
    );
    return 'created';
  }

  const existing = fs.readFileSync(gitignorePath, 'utf8');
  const existingLines = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
  const missing = entries.filter((entry) => {
    const bare = entry.replace(/\/$/, '');
    return (
      !existingLines.has(entry) &&
      !existingLines.has(bare) &&
      !existingLines.has(`/${entry}`) &&
      !existingLines.has(`/${bare}`)
    );
  });

  if (missing.length === 0) {
    return 'unchanged';
  }

  const sep = existing.length === 0 || existing.endsWith('\n') ? '' : '\n';
  const suffix = `${sep}\n# WIS local state and generated dashboard\n${missing.join('\n')}\n`;
  writeTextFileSafe(gitignorePath, `${existing}${suffix}`, initWriteOptions(targetDir));
  return 'updated';
}

function ensureMcpJsonWisEntry(targetDir: string, force: boolean): 'created' | 'updated' | 'unchanged' {
  const mcpJsonDest = path.join(targetDir, '.mcp.json');
  const wisEntry = {
    command: 'node',
    args: ['./node_modules/wis-oss/bin/wis.mjs', 'mcp', '--dir', '.'],
  };

  if (!fs.existsSync(mcpJsonDest)) {
    writeTextFileSafe(
      mcpJsonDest,
      `${JSON.stringify({ mcpServers: { wis: wisEntry } }, null, 2)}\n`,
      initWriteOptions(targetDir)
    );
    return 'created';
  }

  let parsed: unknown;
  let parsedOk = false;
  try {
    parsed = JSON.parse(fs.readFileSync(mcpJsonDest, 'utf8')) as unknown;
    parsedOk = true;
  } catch {
    parsedOk = false;
  }

  if (parsedOk) {
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const rootObj = parsed as Record<string, unknown>;
      const serversObj =
        rootObj.mcpServers &&
        typeof rootObj.mcpServers === 'object' &&
        !Array.isArray(rootObj.mcpServers)
          ? (rootObj.mcpServers as Record<string, unknown>)
          : {};

      if (serversObj.wis && !force) {
        return 'unchanged';
      }

      const merged = {
        ...rootObj,
        mcpServers: {
          ...serversObj,
          wis: wisEntry,
        },
      };
      writeTextFileSafe(mcpJsonDest, `${JSON.stringify(merged, null, 2)}\n`, initWriteOptions(targetDir));
      return 'updated';
    }
  }

  if (force) {
    writeTextFileSafe(
      mcpJsonDest,
      `${JSON.stringify({ mcpServers: { wis: wisEntry } }, null, 2)}\n`,
      initWriteOptions(targetDir)
    );
    return 'updated';
  }
  return 'unchanged';
}

function copyClaudeKit(targetDir: string, force: boolean): { created: string[]; updated: string[] } {
  const kitRoot = path.join(PACKAGE_ROOT, 'claude-kit');
  const created: string[] = [];
  const updated: string[] = [];

  if (!fs.existsSync(kitRoot)) {
    return { created, updated };
  }

  const claudeMdSrc = path.join(kitRoot, 'CLAUDE.md');
  const claudeMdDest = path.join(targetDir, 'CLAUDE.md');
  if (fs.existsSync(claudeMdSrc)) {
    const kitContent = fs
      .readFileSync(claudeMdSrc, 'utf8')
      .replace(/^#\s+Website Improvement System \(WIS\) Project Instructions/m, '# Website Intelligence Sentinel (WIS)')
      .replace(/Website Improvement System/g, 'Website Intelligence Sentinel')
      .trim();
    if (!fs.existsSync(claudeMdDest) || force) {
      writeTextFileSafe(claudeMdDest, `${kitContent}\n`, initWriteOptions(targetDir));
      created.push('CLAUDE.md');
    } else {
      const existing = fs.readFileSync(claudeMdDest, 'utf8');
      if (!/#\s+Website (?:Intelligence Sentinel|Improvement System) \(WIS\)/i.test(existing)) {
        const sep =
          existing.length === 0
            ? ''
            : existing.endsWith('\n\n')
              ? ''
              : existing.endsWith('\n')
                ? '\n'
                : '\n\n';
        writeTextFileSafe(claudeMdDest, `${existing}${sep}${kitContent}\n`, initWriteOptions(targetDir));
        updated.push('CLAUDE.md (appended WIS section)');
      }
    }
  }

  const commandsSrcDir = path.join(kitRoot, '.claude', 'commands');
  const commandsDestDir = path.join(targetDir, '.claude', 'commands');
  if (fs.existsSync(commandsSrcDir)) {
    for (const file of fs.readdirSync(commandsSrcDir).sort()) {
      if (!file.endsWith('.md')) continue;
      const src = path.join(commandsSrcDir, file);
      const dest = path.join(commandsDestDir, file);
      if (!fs.existsSync(dest) || force) {
        writeTextFileSafe(dest, fs.readFileSync(src, 'utf8'), initWriteOptions(targetDir));
        created.push(path.join('.claude', 'commands', file));
      }
    }
  }

  const mcpStatus = ensureMcpJsonWisEntry(targetDir, force);
  if (mcpStatus === 'created') {
    created.push('.mcp.json');
  } else if (mcpStatus === 'updated') {
    updated.push('.mcp.json (merged wis server)');
  }

  return { created, updated };
}

function getGitStagedFiles(repoDir: string): string[] {
  let stdout: string;
  try {
    // --relative scopes the list to repoDir and prints paths relative to it (git otherwise
    // prints paths relative to the repository top level), and -z disables the C-style
    // quoting git applies to non-ASCII or special-character file names.
    stdout = execFileSync(
      'git',
      ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '--relative', '-z'],
      {
        cwd: repoDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 64 * 1024 * 1024,
      }
    );
  } catch {
    throw new Error('`wis gate --staged` requires a Git repository with `git` installed.');
  }

  return stdout
    .split('\0')
    .filter(Boolean)
    .map((rel) => path.resolve(repoDir, rel))
    .filter((abs) => fs.existsSync(abs));
}

export async function main(argv: string[]): Promise<number> {
  const { positionals, flags, errors: usageErrors } = parseCliArgs(argv);
  const command = positionals[0];

  if (usageErrors.length > 0) {
    if (flags.json === true) {
      console.error(JSON.stringify({ ok: false, error: usageErrors.join(' ') }));
    } else {
      for (const usageError of usageErrors) {
        console.error(`WIS error: ${usageError}`);
      }
      console.error('Run `wis --help` for usage.');
    }
    return 2;
  }

  if (flags.version) {
    console.log(`wis-oss ${WIS_VERSION}`);
    return 0;
  }
  if (!command || flags.help || command === 'help') {
    printHelp();
    return 0;
  }

  const asJson = flags.json === true;
  const targetDir = path.resolve(getStringFlag(flags, 'dir') ?? process.cwd());
  const explicitConfig = getStringFlag(flags, 'config');

  try {
    switch (command) {
      case 'init': {
        const force = flags.force === true;
        const configPath = path.join(targetDir, 'wis.config.json');
        const created: string[] = [];
        const updated: string[] = [];

        fs.mkdirSync(targetDir, { recursive: true });
        if (!fs.existsSync(configPath) || force) {
          const starter = createStarterConfig({
            siteName: getStringFlag(flags, 'name') ?? path.basename(targetDir),
            siteUrl: getStringFlag(flags, 'url') ?? 'https://example.com',
          });
          const siteUrlProblem = describeSiteUrlProblem(starter.siteUrl);
          if (siteUrlProblem) {
            throw new Error(`Invalid --url value: ${siteUrlProblem}`);
          }
          writeTextFileSafe(configPath, `${JSON.stringify(starter, null, 2)}\n`, initWriteOptions(targetDir));
          created.push('wis.config.json');
        }

        const stateDir = path.join(targetDir, '.wis');
        fs.mkdirSync(stateDir, { recursive: true });

        const gitignoreStatus = ensureGitignoreEntries(targetDir, ['.wis/', 'wis-dashboard.html']);
        if (gitignoreStatus === 'created') {
          created.push('.gitignore');
        } else if (gitignoreStatus === 'updated') {
          updated.push('.gitignore (added .wis/ and wis-dashboard.html)');
        }

        if (flags.claude === true) {
          const claudeKitResult = copyClaudeKit(targetDir, force);
          created.push(...claudeKitResult.created);
          updated.push(...claudeKitResult.updated);
        }

        if (asJson) {
          console.log(JSON.stringify({ ok: true, dir: targetDir, created, updated }, null, 2));
        } else {
          console.log(`Initialized WIS in ${targetDir}`);
          if (created.length === 0 && updated.length === 0) {
            console.log('  All starter files already exist (use --force to overwrite).');
          } else {
            for (const f of created) {
              console.log(`  + ${f}`);
            }
            for (const u of updated) {
              console.log(`  ~ ${u}`);
            }
          }
          if (flags.claude !== true) {
            console.log('  Tip: run `wis init --claude` to install Claude Code commands and .mcp.json.');
          }
        }
        return 0;
      }

      case 'audit': {
        const { config, rootDir } = loadConfig(targetDir, explicitConfig);
        const seo = runSeoAudit(rootDir, config);
        const aeo = auditAeoSubstrate(rootDir, config, seo.pages);

        if (flags.record === true) {
          const combinedErrors =
            seo.findings.filter((f) => f.severity === 'error').length +
            aeo.findings.filter((f) => f.severity === 'error').length;
          const receipt = createLaneResult({
            laneId: 'audit',
            siteUrl: config.siteUrl,
            state: combinedErrors === 0 ? 'CLOSED_VERIFIED' : 'PROPOSED',
            summary: `SEO ${seo.score}/100, AEO ${aeo.score}/100 across ${seo.pagesScanned} page(s).`,
            score: Math.round((seo.score + aeo.score) / 2),
            findingsCount: seo.findings.length + aeo.findings.length,
            evidence: {
              seoScore: seo.score,
              aeoScore: aeo.score,
              pagesScanned: seo.pagesScanned,
              hasLlmsTxt: aeo.hasLlmsTxt,
              hasSitemap: seo.hasSitemap,
            },
          });
          appendReceipt(getLedgerPath(rootDir, config.stateDir), receipt);
        }

        if (asJson) {
          console.log(JSON.stringify({ seo, aeo }, null, 2));
        } else {
          console.log(`WIS Audit: ${config.siteName} (${config.siteUrl})`);
          console.log(`  Technical SEO score : ${seo.score}/100 (${seo.pagesScanned} pages, ${seo.findings.length} findings)`);
          console.log(`  AEO/GEO score       : ${aeo.score}/100 (llms.txt: ${aeo.hasLlmsTxt ? 'yes' : 'no'}, JSON-LD pages: ${aeo.jsonLdPagesCount})`);
          const allFindings = [
            ...seo.findings.map((f) => ({ scope: 'SEO', ...f })),
            ...aeo.findings.map((f) => ({ scope: 'AEO', ...f })),
          ];
          if (allFindings.length > 0) {
            console.log('\nFindings:');
            for (const f of allFindings) {
              console.log(`  [${f.scope}/${f.severity}] ${f.file}: ${f.message}`);
              console.log(`    -> ${f.action}`);
            }
          }
        }
        return 0;
      }

      case 'topics': {
        const { config, rootDir } = loadConfig(targetDir, explicitConfig);
        const connectors = createConnectors(config);
        const gscFlag = getStringFlag(flags, 'gsc');
        const csvPath = gscFlag ? path.resolve(gscFlag) : undefined;
        const queries = await connectors.searchConsole.fetchQueries({
          siteUrl: config.siteUrl,
          csvPath,
        });
        const limit = parsePositiveIntFlag(getStringFlag(flags, 'limit'), 'limit');
        const ledgerFlag = getStringFlag(flags, 'ledger');
        const markPublished = parseCsvFlagList(getStringFlag(flags, 'complete'));
        const markDismissed = parseCsvFlagList(getStringFlag(flags, 'dismiss'));

        const report = discoverTopicOpportunities(rootDir, config, {
          queries,
          limit,
          ledgerPath: ledgerFlag ? path.resolve(ledgerFlag) : undefined,
          markPublished,
          markDismissed,
        });

        if (flags.record === true) {
          const receipt = createLaneResult({
            laneId: 'topics',
            siteUrl: config.siteUrl,
            state: 'PROPOSED',
            summary: `Identified ${report.opportunities.length} prioritized topic opportunities from ${report.queriesAnalyzed} queries.`,
            findingsCount: report.opportunities.length,
            evidence: {
              queriesAnalyzed: report.queriesAnalyzed,
              existingPagesCount: report.existingPagesCount,
              topSlugs: report.opportunities.slice(0, 5).map((o) => o.slug),
            },
          });
          appendReceipt(getLedgerPath(rootDir, config.stateDir), receipt);
        }

        if (asJson) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log(`WIS Topics: ${config.siteName} (${report.queriesAnalyzed} queries analyzed, ${report.existingPagesCount} pages inventoried)`);
          if (markPublished?.length) {
            console.log(`  Marked published : ${markPublished.join(', ')}`);
          }
          if (markDismissed?.length) {
            console.log(`  Marked dismissed : ${markDismissed.join(', ')}`);
          }
          for (const opp of report.opportunities) {
            const metricTag = opp.metrics
              ? ` | ${opp.metrics.impressions} imp, pos ${opp.metrics.position}, ${(opp.metrics.ctr * 100).toFixed(1)}% CTR`
              : '';
            console.log(`  [P${opp.priority}] (${opp.category}) ${opp.title}${metricTag}`);
            console.log(`       Slug: ${opp.slug} | Route: ${opp.targetRoute}`);
            console.log(`       Action: ${opp.suggestedAction}`);
          }
        }
        return 0;
      }

      case 'gate': {
        const { config, rootDir } = loadConfig(targetDir, explicitConfig);
        const targetArgs = positionals.slice(1);
        const copyEnabled = flags['design-only'] === true ? false : config.qualityGates.copyEnabled;
        const designEnabled = flags['copy-only'] === true ? false : config.qualityGates.designEnabled;

        if (flags.staged === true && targetArgs.length > 0) {
          console.error(
            'WIS error: --staged checks the staged files under --dir and cannot be combined with explicit paths.'
          );
          return 2;
        }

        let report: QualityGateReport;
        if (flags.staged === true) {
          const stagedTargets = getGitStagedFiles(rootDir);
          report =
            stagedTargets.length === 0
              ? {
                  apiVersion: 1,
                  type: 'wis.quality_gate.v1',
                  pass: true,
                  filesChecked: 0,
                  filesFixed: 0,
                  totalFindings: 0,
                  copyFindings: 0,
                  designFindings: 0,
                  results: [],
                }
              : runQualityGates(stagedTargets, {
                  copy: copyEnabled,
                  design: designEnabled,
                  fix: flags.fix === true,
                  maxUppercaseRules: config.qualityGates.maxUppercaseRules,
                  ignorePaths: config.qualityGates.ignorePaths,
                  baseDir: rootDir,
                });
        } else {
          const targets =
            targetArgs.length > 0
              ? targetArgs.map((p) => path.resolve(p))
              : getDefaultGateTargets(rootDir);

          report = runQualityGates(targets, {
            copy: copyEnabled,
            design: designEnabled,
            fix: flags.fix === true,
            maxUppercaseRules: config.qualityGates.maxUppercaseRules,
            ignorePaths: config.qualityGates.ignorePaths,
            baseDir: targetArgs.length > 0 ? process.cwd() : rootDir,
          });
        }

        if (flags.record === true) {
          const receipt = createLaneResult({
            laneId: 'quality-gates',
            siteUrl: config.siteUrl,
            state: report.pass ? 'CLOSED_VERIFIED' : 'BLOCKED',
            summary: report.pass
              ? `Quality gate passed across ${report.filesChecked} file(s).`
              : `Quality gate blocked: ${report.totalFindings} finding(s) across ${report.filesChecked} file(s).`,
            findingsCount: report.totalFindings,
            evidence: {
              filesChecked: report.filesChecked,
              copyFindings: report.copyFindings,
              designFindings: report.designFindings,
              stagedOnly: flags.staged === true,
            },
            failureReason: report.pass ? undefined : `${report.totalFindings} anti-AI copy/design tell(s) detected.`,
          });
          appendReceipt(getLedgerPath(rootDir, config.stateDir), receipt);
        }

        if (asJson) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          const status = report.pass ? 'PASS' : 'FAIL';
          console.log(
            `${status} [WIS Quality Gate]: checked ${report.filesChecked} file(s), ${report.totalFindings} finding(s) (${report.copyFindings} copy, ${report.designFindings} design).`
          );
          if (report.filesFixed > 0) {
            console.log(`  Auto-scrubbed copy tells in ${report.filesFixed} file(s).`);
          }
          for (const fileRes of report.results) {
            if (!fileRes.pass) {
              console.log(`\n  File: ${fileRes.file}`);
              for (const fn of fileRes.findings) {
                console.log(
                  `    - L${fn.line} [${fn.gate}:${fn.code}] (${fn.count}x, "${fn.sample}") -> ${fn.action}`
                );
              }
            }
          }
        }
        return report.pass ? 0 : 1;
      }

      case 'aeo-init': {
        const { config, rootDir } = loadConfig(targetDir, explicitConfig);
        const result = initAeoSubstrate(rootDir, config, {
          publicDirOverride: getStringFlag(flags, 'public'),
          force: flags.force === true,
          dryRun: flags['dry-run'] === true,
          includeSitemap: flags['with-sitemap'] === true,
        });

        if (asJson) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(
            result.dryRun
              ? `WIS AEO Init (dry-run) for ${config.siteName}:`
              : `WIS AEO Init complete for ${config.siteName}:`
          );
          for (const w of result.written) {
            console.log(`  + ${w}`);
          }
          for (const s of result.skipped) {
            console.log(`  = ${s} (already exists; pass --force to overwrite)`);
          }
        }
        return 0;
      }

      case 'sitemap': {
        const { config, rootDir } = loadConfig(targetDir, explicitConfig);
        const result = writeSitemapXml(rootDir, config, {
          publicDirOverride: getStringFlag(flags, 'public'),
          force: flags.force === true,
          dryRun: flags['dry-run'] === true,
        });

        if (asJson) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          if (!result.written) {
            console.log(
              `WIS Sitemap skipped: ${result.path} already exists (${result.urlCount} URLs; pass --force to overwrite).`
            );
          } else if (result.dryRun) {
            console.log(`WIS Sitemap (dry-run): would write ${result.path} (${result.urlCount} URLs).`);
          } else {
            console.log(`WIS Sitemap written: ${result.path} (${result.urlCount} URLs).`);
          }
          for (const skippedPage of result.excluded) {
            console.log(`  - left out ${skippedPage.file} (${skippedPage.reason})`);
          }
        }
        return 0;
      }

      case 'verify': {
        const { config, rootDir } = loadConfig(targetDir, explicitConfig);
        const targetUrl = positionals[1] ?? getStringFlag(flags, 'url') ?? config.siteUrl;
        const routesFlag = getStringFlag(flags, 'routes');
        const routes = routesFlag
          ? routesFlag.split(',').map((r) => r.trim()).filter(Boolean)
          : config.routes;

        const compareCrawlersList = parseCsvFlagList(getStringFlag(flags, 'compare-crawlers'));
        const compareUserAgents: boolean | string[] | undefined = compareCrawlersList
          ? compareCrawlersList
          : flags['compare-ua'] === true
            ? true
            : undefined;

        const report = await verifyLiveSite(targetUrl, {
          routes,
          recordReceipt: flags['no-record'] !== true,
          rootDir,
          stateDir: config.stateDir,
          userAgent: getStringFlag(flags, 'user-agent'),
          checkCanonicals: flags['no-canonical-check'] !== true,
          checkSoft404: flags['no-soft-404'] !== true,
          soft404Path: getStringFlag(flags, 'soft-404-path'),
          compareUserAgents,
        });

        if (asJson) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log(`WIS Verify [${report.state}]: ${report.siteUrl}`);
          for (const c of report.checks) {
            const mark = c.ok ? 'PASS' : c.status === 'inconclusive' ? 'COULD NOT CHECK' : 'FAIL';
            const detail = c.ok ? `HTTP ${c.httpStatus} (${c.elapsedMs}ms)` : c.failureReason;
            console.log(`  [${mark}] (${c.kind}) ${c.url} -> ${detail}`);
          }
        }
        return report.passed ? 0 : 1;
      }

      case 'dashboard': {
        const { config, rootDir } = loadConfig(targetDir, explicitConfig);
        const connectors = createConnectors(config);
        const gscFlag = getStringFlag(flags, 'gsc');
        const csvPath = gscFlag ? path.resolve(gscFlag) : undefined;
        const seo = runSeoAudit(rootDir, config);
        const aeo = auditAeoSubstrate(rootDir, config, seo.pages);
        const queries = await connectors.searchConsole.fetchQueries({
          siteUrl: config.siteUrl,
          csvPath,
        });
        const topics = discoverTopicOpportunities(rootDir, config, {
          queries,
          precomputedPages: seo.pages,
        });
        const gates = runQualityGates(getDefaultGateTargets(rootDir), {
          copy: config.qualityGates.copyEnabled,
          design: config.qualityGates.designEnabled,
          maxUppercaseRules: config.qualityGates.maxUppercaseRules,
          ignorePaths: config.qualityGates.ignorePaths,
          baseDir: rootDir,
        });
        const receipts = readReceipts(getLedgerPath(rootDir, config.stateDir));
        const outFlag = getStringFlag(flags, 'out');
        const outPath = outFlag ? path.resolve(outFlag) : path.join(rootDir, 'wis-dashboard.html');
        const written = writeDashboardHtml(outPath, {
          config,
          seo,
          aeo,
          topics,
          gates,
          connectors: connectors.statuses(),
          receipts,
          generatedAt: new Date().toISOString(),
        });

        if (asJson) {
          console.log(
            JSON.stringify(
              {
                dashboardPath: written,
                seoScore: seo.score,
                aeoScore: aeo.score,
                gatePass: gates.pass,
                topicCount: topics.opportunities.length,
                receiptsCount: receipts.length,
              },
              null,
              2
            )
          );
        } else {
          console.log(`Generated WIS dashboard: ${written}`);
          console.log(
            `  SEO: ${seo.score}/100 | AEO: ${aeo.score}/100 | Gate: ${gates.pass ? 'PASS' : 'FAIL'} | Topics: ${topics.opportunities.length}`
          );
        }
        return 0;
      }

      case 'mcp': {
        await startMcpStdioServer({ defaultDir: targetDir });
        return 0;
      }

      default:
        console.error(`Unknown command: ${command}\nRun \`wis --help\` for usage.`);
        return 2;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (asJson) {
      console.error(JSON.stringify({ ok: false, error: message }));
    } else {
      console.error(`WIS error: ${message}`);
    }
    return 1;
  }
}
