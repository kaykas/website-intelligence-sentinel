import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStarterConfig, loadConfig } from './config.js';
import { createConnectors } from './connectors/index.js';
import { appendReceipt, createLaneResult, getLedgerPath, readReceipts } from './contracts.js';
import { startMcpStdioServer } from './mcp-server.js';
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
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const valueFlags = new Set([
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
  ]);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        if (valueFlags.has(key) && i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
          flags[key] = argv[i + 1];
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else if (token === '-h') {
      flags.help = true;
    } else if (token === '-v') {
      flags.version = true;
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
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
  topics     Discover prioritized content and SEO topic opportunities (--gsc <csv>, --complete <slug>, --dismiss <slug>)
  gate       Run fail-closed anti-AI copy gate (34+ tells) and design-tells gate (20 checks; supports --fix and --staged)
  aeo-init   Generate public/llms.txt, public/llms-full.txt, and train-vs-cite robots.txt (add --with-sitemap for sitemap.xml)
  sitemap    Generate public/sitemap.xml from discovered routes and canonical URLs
  verify     Verify a live or preview URL and emit an honest LaneResultV1 receipt
  dashboard  Generate a self-contained static HTML dashboard (wis-dashboard.html)
  mcp        Start the JSON-RPC 2.0 stdio MCP server for Claude Code, Cursor, or Claude Desktop

Common options:
  --dir <path>      Target site directory (default: current directory)
  --config <path>   Explicit path to wis.config.json
  --json            Emit machine-readable JSON output
  --record          Append a LaneResultV1 receipt to .wis/receipts.jsonl
  --help, -h        Show help
  --version, -v     Show version
`);
}

function ensureGitignoreEntries(
  targetDir: string,
  entries: string[]
): 'created' | 'updated' | 'unchanged' {
  const gitignorePath = path.join(targetDir, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    fs.writeFileSync(
      gitignorePath,
      `# WIS local state and generated dashboard\n${entries.join('\n')}\n`,
      'utf8'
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
  fs.writeFileSync(gitignorePath, `${existing}${suffix}`, 'utf8');
  return 'updated';
}

function ensureMcpJsonWisEntry(targetDir: string, force: boolean): 'created' | 'updated' | 'unchanged' {
  const mcpJsonDest = path.join(targetDir, '.mcp.json');
  const wisEntry = {
    command: 'node',
    args: ['./node_modules/wis-oss/bin/wis.mjs', 'mcp', '--dir', '.'],
  };

  if (!fs.existsSync(mcpJsonDest)) {
    fs.writeFileSync(
      mcpJsonDest,
      `${JSON.stringify({ mcpServers: { wis: wisEntry } }, null, 2)}\n`,
      'utf8'
    );
    return 'created';
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(mcpJsonDest, 'utf8')) as unknown;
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
      fs.writeFileSync(mcpJsonDest, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
      return 'updated';
    }
  } catch {
    if (!force) {
      return 'unchanged';
    }
  }

  if (force) {
    fs.writeFileSync(
      mcpJsonDest,
      `${JSON.stringify({ mcpServers: { wis: wisEntry } }, null, 2)}\n`,
      'utf8'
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
      fs.writeFileSync(claudeMdDest, `${kitContent}\n`, 'utf8');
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
        fs.writeFileSync(claudeMdDest, `${existing}${sep}${kitContent}\n`, 'utf8');
        updated.push('CLAUDE.md (appended WIS section)');
      }
    }
  }

  const commandsSrcDir = path.join(kitRoot, '.claude', 'commands');
  const commandsDestDir = path.join(targetDir, '.claude', 'commands');
  if (fs.existsSync(commandsSrcDir)) {
    fs.mkdirSync(commandsDestDir, { recursive: true });
    for (const file of fs.readdirSync(commandsSrcDir).sort()) {
      if (!file.endsWith('.md')) continue;
      const src = path.join(commandsSrcDir, file);
      const dest = path.join(commandsDestDir, file);
      if (!fs.existsSync(dest) || force) {
        fs.copyFileSync(src, dest);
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
    stdout = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], {
      cwd: repoDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    throw new Error('`wis gate --staged` requires a Git repository with `git` installed.');
  }

  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((rel) => path.resolve(repoDir, rel))
    .filter((abs) => fs.existsSync(abs));
}

export async function main(argv: string[]): Promise<number> {
  const { positionals, flags } = parseCliArgs(argv);
  const command = positionals[0];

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
          fs.writeFileSync(configPath, `${JSON.stringify(starter, null, 2)}\n`, 'utf8');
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
        const limitStr = getStringFlag(flags, 'limit');
        const limit = limitStr ? Number(limitStr) : undefined;
        const ledgerFlag = getStringFlag(flags, 'ledger');
        const markPublished = parseCsvFlagList(getStringFlag(flags, 'complete'));
        const markDismissed = parseCsvFlagList(getStringFlag(flags, 'dismiss'));

        const report = discoverTopicOpportunities(rootDir, config, {
          queries,
          limit: limit && Number.isFinite(limit) ? limit : undefined,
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
        } else if (!result.written) {
          console.log(
            `WIS Sitemap skipped: ${result.path} already exists (${result.urlCount} URLs; pass --force to overwrite).`
          );
        } else if (result.dryRun) {
          console.log(`WIS Sitemap (dry-run): would write ${result.path} (${result.urlCount} URLs).`);
        } else {
          console.log(`WIS Sitemap written: ${result.path} (${result.urlCount} URLs).`);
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

        const report = await verifyLiveSite(targetUrl, {
          routes,
          recordReceipt: flags.record !== false,
          rootDir,
          stateDir: config.stateDir,
        });

        if (asJson) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log(`WIS Verify [${report.state}]: ${report.siteUrl}`);
          for (const c of report.checks) {
            const mark = c.ok ? 'PASS' : 'FAIL';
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
