import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { isPathInsideRoot, loadConfig } from './config.js';
import { createConnectors } from './connectors/index.js';
import { getLedgerPath, readReceipts } from './contracts.js';
import { auditAeoSubstrate, initAeoSubstrate } from './protocols/aeo-geo.js';
import { writeDashboardHtml } from './protocols/dashboard.js';
import { getDefaultGateTargets, runQualityGates } from './protocols/quality-gates.js';
import { runSeoAudit } from './protocols/seo-audit.js';
import { discoverTopicOpportunities } from './protocols/topics.js';
import { validateVerifyTargetUrl, verifyLiveSite } from './protocols/verify.js';
import { WIS_VERSION } from './version.js';

export const MAX_MCP_MESSAGE_BYTES = 4 * 1024 * 1024; // 4 MB

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const ACCESS_DENIED_MESSAGE = 'Access denied: path must remain inside the project root.';

function accessDeniedResult(): { content: Array<{ type: 'text'; text: string }>; isError: true } {
  return {
    isError: true,
    content: [{ type: 'text', text: ACCESS_DENIED_MESSAGE }],
  };
}

function resolveContainedPath(mcpRoot: string, baseDir: string, rawPath: string): string | null {
  const resolved = path.resolve(baseDir, rawPath);
  const rel = path.relative(mcpRoot, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  if (!isPathInsideRoot(mcpRoot, resolved)) {
    return null;
  }
  return resolved;
}

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'wis_audit',
    description:
      'Run technical SEO and AEO/GEO substrate audit on a local site directory. Returns scores, page inventory, and prioritized findings.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: {
          type: 'string',
          description: 'Path to site repository root (must remain inside server root).',
        },
      },
    },
  },
  {
    name: 'wis_topics',
    description:
      'Discover prioritized content and SEO topic opportunities from local page inventory and optional GSC CSV export, or update topic ledger status.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Path to site repository root.' },
        gscCsvPath: {
          type: 'string',
          description: 'Optional path to Google Search Console CSV export inside the project root.',
        },
        limit: { type: 'number', description: 'Maximum number of opportunities to return.' },
        markPublished: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional topic slugs to mark as published in the deduplication ledger.',
        },
        markDismissed: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional topic slugs to dismiss from future topic queues.',
        },
      },
    },
  },
  {
    name: 'wis_gate',
    description:
      'Run fail-closed anti-AI copy gate (34+ writing tells) and anti-AI design-tells gate (20 deterministic UI/CSS/a11y checks).',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Base directory for relative paths.' },
        paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Files or directories to check inside the project root (defaults to dir).',
        },
        copyOnly: { type: 'boolean', description: 'Run only anti-AI copy checks.' },
        designOnly: { type: 'boolean', description: 'Run only anti-AI design-tells checks.' },
        fix: {
          type: 'boolean',
          description:
            'Automatically scrub deterministic copy tells in plain prose within .md, .mdx, and .txt files only (never modifies code or markup files).',
        },
      },
    },
  },
  {
    name: 'wis_aeo_check',
    description:
      'Audit AEO/GEO readiness: llms.txt, llms-full.txt, train-vs-cite robots.txt policy, JSON-LD structured data, and /ai-instructions.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Path to site repository root.' },
      },
    },
  },
  {
    name: 'wis_aeo_init',
    description:
      'Scaffold or preview AEO/GEO substrate files (llms.txt, llms-full.txt, train-vs-cite robots.txt, and optional sitemap.xml) inside the project public directory.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Path to site repository root.' },
        publicDir: {
          type: 'string',
          description: 'Optional override for public output directory inside the project root.',
        },
        includeSitemap: {
          type: 'boolean',
          description: 'Also generate sitemap.xml from discovered canonical routes.',
        },
        force: {
          type: 'boolean',
          description: 'Overwrite existing substrate files when true.',
        },
        dryRun: {
          type: 'boolean',
          description: 'Return generated file previews without writing to disk.',
        },
      },
    },
  },
  {
    name: 'wis_verify',
    description:
      'Verify a live or preview URL (HTTP 200, title, meta description, canonical, robots.txt, llms.txt, zero error markers) and emit a LaneResultV1 receipt.',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        url: { type: 'string', description: 'Base URL to verify (e.g. https://example.com).' },
        routes: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of routes to smoke-test (defaults to config.routes).',
        },
        dir: { type: 'string', description: 'Site root directory for recording the receipt.' },
        record: { type: 'boolean', description: 'Append LaneResultV1 receipt to .wis/receipts.jsonl.' },
      },
    },
  },
  {
    name: 'wis_dashboard',
    description:
      'Generate a self-contained, zero-slop static HTML Website Intelligence Sentinel dashboard (wis-dashboard.html) aggregating SEO, AEO, topics, quality gates, and receipts.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Path to site repository root.' },
        outPath: {
          type: 'string',
          description: 'Output HTML file path inside the project root (defaults to <dir>/wis-dashboard.html).',
        },
        gscCsvPath: {
          type: 'string',
          description: 'Optional GSC CSV export inside the project root for topic signals.',
        },
      },
    },
  },
];

export interface McpHandlerOptions {
  defaultDir?: string;
  fetchImpl?: typeof fetch;
}

export async function handleMcpToolCall(
  name: string,
  args: Record<string, unknown>,
  options: McpHandlerOptions = {}
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  const mcpRoot = path.resolve(options.defaultDir ?? process.cwd());

  const requestedDir =
    typeof args.dir === 'string' && args.dir.trim() ? args.dir.trim() : undefined;
  const baseDir = requestedDir ? resolveContainedPath(mcpRoot, mcpRoot, requestedDir) : mcpRoot;
  if (!baseDir) {
    return accessDeniedResult();
  }

  switch (name) {
    case 'wis_audit': {
      const { config, rootDir } = loadConfig(baseDir);
      const seo = runSeoAudit(rootDir, config);
      const aeo = auditAeoSubstrate(rootDir, config, seo.pages);
      return {
        content: [{ type: 'text', text: JSON.stringify({ seo, aeo }, null, 2) }],
      };
    }

    case 'wis_topics': {
      let csvPath: string | undefined;
      if (typeof args.gscCsvPath === 'string' && args.gscCsvPath.trim()) {
        const containedCsv = resolveContainedPath(mcpRoot, baseDir, args.gscCsvPath.trim());
        if (!containedCsv) {
          return accessDeniedResult();
        }
        csvPath = containedCsv;
      }

      const markPublished = Array.isArray(args.markPublished)
        ? args.markPublished.filter((s): s is string => typeof s === 'string')
        : undefined;
      const markDismissed = Array.isArray(args.markDismissed)
        ? args.markDismissed.filter((s): s is string => typeof s === 'string')
        : undefined;

      const { config, rootDir } = loadConfig(baseDir);
      const connectors = createConnectors(config);
      const queries = await connectors.searchConsole.fetchQueries({
        siteUrl: config.siteUrl,
        csvPath,
      });
      const report = discoverTopicOpportunities(rootDir, config, {
        queries,
        limit: typeof args.limit === 'number' ? args.limit : undefined,
        markPublished,
        markDismissed,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(report, null, 2) }],
      };
    }

    case 'wis_gate': {
      let rawPaths: string[];
      if (Array.isArray(args.paths) && args.paths.length > 0) {
        rawPaths = [];
        for (const p of args.paths) {
          const contained = resolveContainedPath(mcpRoot, baseDir, String(p));
          if (!contained) {
            return accessDeniedResult();
          }
          rawPaths.push(contained);
        }
      } else {
        rawPaths = getDefaultGateTargets(baseDir);
      }

      const { config } = loadConfig(baseDir);
      const report = runQualityGates(rawPaths, {
        copy: args.designOnly === true ? false : config.qualityGates.copyEnabled,
        design: args.copyOnly === true ? false : config.qualityGates.designEnabled,
        fix: args.fix === true,
        maxUppercaseRules: config.qualityGates.maxUppercaseRules,
        ignorePaths: config.qualityGates.ignorePaths,
        baseDir,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(report, null, 2) }],
        isError: !report.pass,
      };
    }

    case 'wis_aeo_check': {
      const { config, rootDir } = loadConfig(baseDir);
      const report = auditAeoSubstrate(rootDir, config);
      return {
        content: [{ type: 'text', text: JSON.stringify(report, null, 2) }],
      };
    }

    case 'wis_aeo_init': {
      let publicDirOverride: string | undefined;
      if (typeof args.publicDir === 'string' && args.publicDir.trim()) {
        const containedPub = resolveContainedPath(mcpRoot, baseDir, args.publicDir.trim());
        if (!containedPub) {
          return accessDeniedResult();
        }
        publicDirOverride = path.relative(baseDir, containedPub) || '.';
      }

      const { config, rootDir } = loadConfig(baseDir);
      if (!isPathInsideRoot(mcpRoot, path.resolve(rootDir, publicDirOverride ?? config.publicDir))) {
        return accessDeniedResult();
      }

      const result = initAeoSubstrate(rootDir, config, {
        publicDirOverride,
        force: args.force === true,
        dryRun: args.dryRun === true,
        includeSitemap: args.includeSitemap === true,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    }

    case 'wis_verify': {
      const url = typeof args.url === 'string' ? args.url.trim() : '';
      if (!url) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ error: 'Missing required argument: url' }) }],
          isError: true,
        };
      }
      try {
        validateVerifyTargetUrl(url);
      } catch (err) {
        return {
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
          isError: true,
        };
      }

      const { config, rootDir } = loadConfig(baseDir);
      const routes = Array.isArray(args.routes)
        ? args.routes.map((r) => String(r))
        : config.routes;
      const report = await verifyLiveSite(url, {
        routes,
        recordReceipt: args.record === true,
        rootDir,
        stateDir: config.stateDir,
        fetchImpl: options.fetchImpl,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(report, null, 2) }],
        isError: !report.passed,
      };
    }

    case 'wis_dashboard': {
      let csvPath: string | undefined;
      if (typeof args.gscCsvPath === 'string' && args.gscCsvPath.trim()) {
        const containedCsv = resolveContainedPath(mcpRoot, baseDir, args.gscCsvPath.trim());
        if (!containedCsv) {
          return accessDeniedResult();
        }
        csvPath = containedCsv;
      }

      let outPath: string;
      if (typeof args.outPath === 'string' && args.outPath.trim()) {
        const containedOut = resolveContainedPath(mcpRoot, baseDir, args.outPath.trim());
        if (!containedOut) {
          return accessDeniedResult();
        }
        outPath = containedOut;
      } else {
        outPath = path.join(baseDir, 'wis-dashboard.html');
      }

      const { config, rootDir } = loadConfig(baseDir);
      const connectors = createConnectors(config);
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

      const writtenPath = writeDashboardHtml(outPath, {
        config,
        seo,
        aeo,
        topics,
        gates,
        connectors: connectors.statuses(),
        receipts,
        generatedAt: new Date().toISOString(),
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                dashboardPath: writtenPath,
                seoScore: seo.score,
                aeoScore: aeo.score,
                gatePass: gates.pass,
                topicOpportunities: topics.opportunities.length,
                receiptsCount: receipts.length,
              },
              null,
              2
            ),
          },
        ],
      };
    }

    default:
      throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32601 });
  }
}

export async function handleJsonRpcMessage(
  msg: JsonRpcRequest,
  options: McpHandlerOptions = {}
): Promise<JsonRpcResponse | null> {
  // Notifications carry no id and expect no reply
  if (msg.id === undefined) {
    return null;
  }

  const id = msg.id ?? null;

  try {
    switch (msg.method) {
      case 'initialize':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: {
              tools: { listChanged: false },
            },
            serverInfo: {
              name: 'wis-oss',
              version: WIS_VERSION,
            },
          },
        };

      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };

      case 'tools/list':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            tools: MCP_TOOLS,
          },
        };

      case 'tools/call': {
        const params = msg.params ?? {};
        const toolName = typeof params.name === 'string' ? params.name : '';
        const toolArgs =
          params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {};

        if (!toolName) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: 'Invalid params: tool name is required.' },
          };
        }

        const result = await handleMcpToolCall(toolName, toolArgs, options);
        return { jsonrpc: '2.0', id, result };
      }

      default:
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${msg.method}` },
        };
    }
  } catch (err) {
    const code =
      typeof (err as { code?: unknown })?.code === 'number'
        ? (err as { code: number }).code
        : -32603;
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code,
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
}

export function startMcpStdioServer(
  options: McpHandlerOptions & { input?: Readable; output?: Writable; maxMessageBytes?: number } = {}
): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const maxMessageBytes = options.maxMessageBytes ?? MAX_MCP_MESSAGE_BYTES;

  return new Promise((resolve) => {
    let buffer = Buffer.alloc(0);
    let useContentLength = false;

    const writeResponse = (response: JsonRpcResponse): void => {
      const payload = JSON.stringify(response);
      if (useContentLength) {
        const len = Buffer.byteLength(payload, 'utf8');
        output.write(`Content-Length: ${len}\r\n\r\n${payload}`);
      } else {
        output.write(`${payload}\n`);
      }
    };

    const dispatchRaw = async (rawJson: string): Promise<void> => {
      const trimmed = rawJson.trim();
      if (!trimmed) return;
      let parsed: JsonRpcRequest;
      try {
        parsed = JSON.parse(trimmed) as JsonRpcRequest;
      } catch {
        writeResponse({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error: invalid JSON.' },
        });
        return;
      }
      const reply = await handleJsonRpcMessage(parsed, options);
      if (reply) {
        writeResponse(reply);
      }
    };

    let processing = Promise.resolve();

    const drainBuffer = (): void => {
      while (buffer.length > 0) {
        // Trim leading CR/LF whitespace between frames
        let wsIdx = 0;
        while (wsIdx < buffer.length && (buffer[wsIdx] === 13 || buffer[wsIdx] === 10)) {
          wsIdx += 1;
        }
        if (wsIdx > 0) {
          buffer = buffer.subarray(wsIdx);
          if (buffer.length === 0) return;
        }

        const headPreview = buffer.subarray(0, Math.min(buffer.length, 64)).toString('latin1');
        if (/^(?:content-length|content-type)\s*:/i.test(headPreview)) {
          useContentLength = true;
          const headerEnd = buffer.indexOf('\r\n\r\n');
          if (headerEnd === -1) {
            if (buffer.length > 8192) {
              buffer = Buffer.alloc(0);
              writeResponse({
                jsonrpc: '2.0',
                id: null,
                error: { code: -32600, message: 'Invalid Request: oversized MCP header block.' },
              });
            }
            return;
          }
          const headerStr = buffer.subarray(0, headerEnd).toString('latin1');
          const match = headerStr.match(/content-length\s*:\s*(\d+)/i);
          if (!match) {
            buffer = buffer.subarray(headerEnd + 4);
            continue;
          }
          const contentLen = Number(match[1]);
          if (!Number.isFinite(contentLen) || contentLen < 0 || contentLen > maxMessageBytes) {
            buffer = Buffer.alloc(0);
            writeResponse({
              jsonrpc: '2.0',
              id: null,
              error: {
                code: -32600,
                message: `Invalid Request: Content-Length exceeds ${maxMessageBytes} bytes.`,
              },
            });
            return;
          }
          const bodyStart = headerEnd + 4;
          if (buffer.length < bodyStart + contentLen) return;
          const body = buffer.subarray(bodyStart, bodyStart + contentLen).toString('utf8');
          buffer = buffer.subarray(bodyStart + contentLen);
          processing = processing.then(() => dispatchRaw(body));
        } else {
          const nlIdx = buffer.indexOf(10); // '\n'
          if (nlIdx === -1) {
            if (buffer.length > maxMessageBytes) {
              buffer = Buffer.alloc(0);
              writeResponse({
                jsonrpc: '2.0',
                id: null,
                error: {
                  code: -32600,
                  message: `Invalid Request: message exceeds ${maxMessageBytes} bytes.`,
                },
              });
            }
            return;
          }
          if (nlIdx > maxMessageBytes) {
            buffer = buffer.subarray(nlIdx + 1);
            writeResponse({
              jsonrpc: '2.0',
              id: null,
              error: {
                code: -32600,
                message: `Invalid Request: message exceeds ${maxMessageBytes} bytes.`,
              },
            });
            continue;
          }
          const line = buffer.subarray(0, nlIdx).toString('utf8');
          buffer = buffer.subarray(nlIdx + 1);
          processing = processing.then(() => dispatchRaw(line));
        }
      }
    };

    input.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      buffer = Buffer.concat([buffer, buf]);
      drainBuffer();
    });

    input.on('end', () => {
      if (buffer.length > 0 && buffer.length <= maxMessageBytes) {
        const tail = buffer.toString('utf8');
        buffer = Buffer.alloc(0);
        processing = processing.then(() => dispatchRaw(tail));
      } else {
        buffer = Buffer.alloc(0);
      }
      processing.finally(() => resolve());
    });
  });
}
