import type { WisConfig } from '../config.js';
import type { ConnectorHealth } from '../connectors/types.js';
import type { LaneResultV1 } from '../contracts.js';
import { assertSafeWriteTarget, writeTextFileSafe } from '../safe-fs.js';
import { WIS_VERSION } from '../version.js';
import type { AeoAuditReport } from './aeo-geo.js';
import type { QualityGateReport } from './quality-gates.js';
import type { SeoAuditReport } from './seo-audit.js';
import type { TopicDiscoveryReport } from './topics.js';

export interface DashboardData {
  config: WisConfig;
  seo: SeoAuditReport;
  aeo: AeoAuditReport;
  topics: TopicDiscoveryReport;
  gates: QualityGateReport;
  connectors: ConnectorHealth[];
  receipts: LaneResultV1[];
  generatedAt: string;
}

function escapeHtml(input: unknown): string {
  const str = input === null || input === undefined ? '' : String(input);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHttpHref(input: unknown): string {
  const str = input === null || input === undefined ? '' : String(input).trim();
  if (/^https?:\/\//i.test(str)) {
    return escapeHtml(str);
  }
  return '#';
}

function formatTimestamp(input: unknown): string {
  const str = input === null || input === undefined ? '' : String(input);
  return str.slice(0, 19).replace('T', ' ');
}

function scoreTone(score: number): string {
  if (score >= 85) return 'tone-good';
  if (score >= 65) return 'tone-warn';
  return 'tone-bad';
}

function stateTone(state: unknown): string {
  const s = String(state ?? '');
  if (s === 'CLOSED_VERIFIED') return 'tone-good';
  if (s === 'BLOCKED' || s === 'REVERTED') return 'tone-bad';
  return 'tone-warn';
}

export function renderDashboardHtml(data: DashboardData): string {
  const verifiedReceipts = data.receipts.filter((r) => r.state === 'CLOSED_VERIFIED').length;
  const combinedFindings = [
    ...data.seo.findings.map((f) => ({
      source: 'SEO',
      severity: f.severity,
      file: f.file,
      message: f.message,
      action: f.action,
    })),
    ...data.aeo.findings.map((f) => ({
      source: 'AEO/GEO',
      severity: f.severity,
      file: f.file,
      message: f.message,
      action: f.action,
    })),
  ];

  const findingsRows =
    combinedFindings.length === 0
      ? `<tr><td colspan="4" class="empty-cell">No technical SEO or AEO findings detected.</td></tr>`
      : combinedFindings
          .map(
            (f) => `<tr>
            <td><span class="tag ${f.severity === 'error' ? 'tone-bad' : f.severity === 'warning' ? 'tone-warn' : 'tone-neutral'}">${escapeHtml(f.source)} / ${escapeHtml(f.severity)}</span></td>
            <td class="mono">${escapeHtml(f.file)}</td>
            <td>${escapeHtml(f.message)}</td>
            <td>${escapeHtml(f.action)}</td>
          </tr>`
          )
          .join('\n');

  const topicRows =
    data.topics.opportunities.length === 0
      ? `<tr><td colspan="5" class="empty-cell">No open topic opportunities in queue.</td></tr>`
      : data.topics.opportunities
          .map((t) => {
            const metricText = t.metrics
              ? `${t.metrics.impressions} imp, pos ${t.metrics.position}, ${(t.metrics.ctr * 100).toFixed(1)}% CTR`
              : 'Local inventory gap';
            return `<tr>
            <td class="mono">${t.priority}</td>
            <td><strong>${escapeHtml(t.title)}</strong><div class="subtext">${escapeHtml(t.suggestedAction)}</div></td>
            <td><span class="tag tone-neutral">${escapeHtml(t.category)}</span></td>
            <td class="mono">${escapeHtml(t.targetRoute)}</td>
            <td class="mono">${escapeHtml(metricText)}</td>
          </tr>`;
          })
          .join('\n');

  const connectorRows = data.connectors
    .map(
      (c) => `<tr>
        <td>${escapeHtml(c.kind)}</td>
        <td class="mono">${escapeHtml(c.id)}</td>
        <td><span class="tag ${c.mode === 'live' ? 'tone-good' : c.mode === 'mock' ? 'tone-neutral' : 'tone-warn'}">${escapeHtml(c.mode)}</span></td>
        <td>${escapeHtml(c.message)}</td>
      </tr>`
    )
    .join('\n');

  const recentReceipts = [...data.receipts].reverse().slice(0, 12);
  const receiptRows =
    recentReceipts.length === 0
      ? `<tr><td colspan="5" class="empty-cell">No receipts logged yet. Run wis audit --record or wis verify to populate the ledger.</td></tr>`
      : recentReceipts
          .map(
            (r) => `<tr>
            <td class="mono">${escapeHtml(r.runId)}</td>
            <td class="mono">${escapeHtml(r.laneId)}</td>
            <td><span class="tag ${stateTone(r.state)}">${escapeHtml(r.state)}</span></td>
            <td>${escapeHtml(r.summary)}</td>
            <td class="mono">${escapeHtml(formatTimestamp(r.createdAt))}Z</td>
          </tr>`
          )
          .join('\n');

  const gateFilesWithIssues = data.gates.results.filter((r) => !r.pass);
  const gateSummaryHtml = data.gates.pass
    ? `<p class="gate-pass-note">All ${data.gates.filesChecked} checked files passed anti-AI copy and design checks with zero findings.</p>`
    : `<ul class="gate-list">${gateFilesWithIssues
        .map(
          (r) =>
            `<li><span class="mono">${escapeHtml(r.file)}</span>: ${r.findings
              .map((fn) => `${escapeHtml(fn.code)} (L${fn.line})`)
              .join(', ')}</li>`
        )
        .join('')}</ul>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>WIS Dashboard: ${escapeHtml(data.config.siteName)}</title>
  <style>
    :root {
      --bg: #f7f6f2;
      --surface: #ffffff;
      --border: #e2e0d8;
      --ink: #171717;
      --muted: #52525b;
      --good: #0f766e;
      --good-bg: #ecfdf5;
      --warn: #b45309;
      --warn-bg: #fffbeb;
      --bad: #b91c1c;
      --bad-bg: #fef2f2;
      --neutral-bg: #f4f4f5;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: var(--bg);
      color: var(--ink);
      line-height: 1.5;
    }
    .wrap {
      max-width: 1120px;
      margin: 0 auto;
      padding: 32px 24px 64px;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: baseline;
      gap: 16px;
      padding-bottom: 20px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 28px;
    }
    h1 {
      margin: 0;
      font-size: 28px;
      font-weight: 650;
      letter-spacing: -0.02em;
    }
    h2 {
      margin: 0 0 14px;
      font-size: 18px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .meta-line {
      color: var(--muted);
      font-size: 14px;
      margin: 4px 0 0;
    }
    .meta-line a {
      color: var(--good);
      text-decoration: none;
    }
    .meta-line a:hover { text-decoration: underline; }
    .meta-line a:focus-visible {
      outline: 2px solid var(--good);
      outline-offset: 2px;
      border-radius: 2px;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
      gap: 16px;
      margin-bottom: 28px;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 18px 20px;
    }
    .metric-label {
      font-size: 13px;
      color: var(--muted);
      margin: 0 0 8px;
    }
    .metric-value {
      font-size: 32px;
      font-weight: 650;
      font-variant-numeric: tabular-nums;
      margin: 0 0 6px;
      line-height: 1.1;
    }
    .metric-detail {
      font-size: 13px;
      color: var(--muted);
      margin: 0;
    }
    section {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 20px 22px;
      margin-bottom: 22px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 14px;
    }
    th, td {
      text-align: left;
      padding: 10px 12px;
      border-top: 1px solid var(--border);
      vertical-align: top;
    }
    thead th {
      border-top: none;
      color: var(--muted);
      font-weight: 600;
      font-size: 13px;
    }
    .mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 12.5px;
      font-variant-numeric: tabular-nums;
    }
    .subtext {
      color: var(--muted);
      font-size: 13px;
      margin-top: 4px;
    }
    .tag {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 550;
      white-space: nowrap;
    }
    .tone-good { color: var(--good); background: var(--good-bg); }
    .tone-warn { color: var(--warn); background: var(--warn-bg); }
    .tone-bad { color: var(--bad); background: var(--bad-bg); }
    .tone-neutral { color: var(--muted); background: var(--neutral-bg); }
    .metric-value.tone-good,
    .metric-value.tone-warn,
    .metric-value.tone-bad {
      background: transparent;
    }
    .empty-cell {
      color: var(--muted);
      font-style: italic;
    }
    .gate-pass-note {
      margin: 0;
      color: var(--good);
      font-size: 14px;
    }
    .gate-list {
      margin: 8px 0 0;
      padding-left: 20px;
      font-size: 14px;
    }
    footer {
      margin-top: 28px;
      font-size: 13px;
      color: var(--muted);
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 12px;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>${escapeHtml(data.config.siteName)}</h1>
        <p class="meta-line">
          Website Intelligence Sentinel report for
          <a href="${safeHttpHref(data.config.siteUrl)}">${escapeHtml(data.config.siteUrl)}</a>
        </p>
      </div>
      <p class="meta-line mono">Generated ${escapeHtml(formatTimestamp(data.generatedAt))}Z</p>
    </header>

    <div class="grid">
      <div class="card">
        <p class="metric-label">Technical SEO score</p>
        <p class="metric-value ${scoreTone(data.seo.score)}">${data.seo.score}/100</p>
        <p class="metric-detail">${data.seo.pagesScanned} pages scanned, ${data.seo.findings.length} findings</p>
      </div>
      <div class="card">
        <p class="metric-label">AEO and GEO readiness</p>
        <p class="metric-value ${scoreTone(data.aeo.score)}">${data.aeo.score}/100</p>
        <p class="metric-detail">llms.txt ${data.aeo.hasLlmsTxt ? 'present' : 'missing'}, JSON-LD on ${data.aeo.jsonLdPagesCount} pages</p>
      </div>
      <div class="card">
        <p class="metric-label">Quality gate status</p>
        <p class="metric-value ${data.gates.pass ? 'tone-good' : 'tone-bad'}">${data.gates.pass ? 'Pass' : 'Fail'}</p>
        <p class="metric-detail">${data.gates.filesChecked} files checked, ${data.gates.totalFindings} findings</p>
      </div>
      <div class="card">
        <p class="metric-label">Topic queue and receipts</p>
        <p class="metric-value">${data.topics.opportunities.length}</p>
        <p class="metric-detail">${verifiedReceipts} verified of ${data.receipts.length} logged receipts</p>
      </div>
    </div>

    <section id="quality-gate">
      <h2>Anti-AI copy and design gate</h2>
      ${gateSummaryHtml}
    </section>

    <section id="topic-queue">
      <h2>Prioritized content topic queue</h2>
      <table>
        <thead>
          <tr>
            <th>Priority</th>
            <th>Opportunity and action</th>
            <th>Category</th>
            <th>Target route</th>
            <th>Signal</th>
          </tr>
        </thead>
        <tbody>
          ${topicRows}
        </tbody>
      </table>
    </section>

    <section id="audit-findings">
      <h2>Technical SEO and AEO findings</h2>
      <table>
        <thead>
          <tr>
            <th>Scope</th>
            <th>File</th>
            <th>Finding</th>
            <th>Recommended action</th>
          </tr>
        </thead>
        <tbody>
          ${findingsRows}
        </tbody>
      </table>
    </section>

    <section id="connectors">
      <h2>Connector status</h2>
      <table>
        <thead>
          <tr>
            <th>Capability</th>
            <th>Provider</th>
            <th>Mode</th>
            <th>Details</th>
          </tr>
        </thead>
        <tbody>
          ${connectorRows}
        </tbody>
      </table>
    </section>

    <section id="receipt-ledger">
      <h2>LaneResultV1 receipt ledger</h2>
      <table>
        <thead>
          <tr>
            <th>Run ID</th>
            <th>Lane</th>
            <th>State</th>
            <th>Summary</th>
            <th>Recorded</th>
          </tr>
        </thead>
        <tbody>
          ${receiptRows}
        </tbody>
      </table>
    </section>

    <footer>
      <span>Website Intelligence Sentinel (WIS) v${escapeHtml(WIS_VERSION)}</span>
      <span>Zero external runtime dependencies</span>
    </footer>
  </div>
</body>
</html>
`;
}

export function writeDashboardHtml(outPath: string, data: DashboardData): string {
  // Refuses to follow a symlink at the output path, checked before any rendering work
  const resolved = assertSafeWriteTarget(outPath);
  const html = renderDashboardHtml(data);
  writeTextFileSafe(resolved, html);
  return resolved;
}
