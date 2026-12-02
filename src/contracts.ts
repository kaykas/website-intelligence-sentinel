import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeTextFileSafe } from './safe-fs.js';

export const LANE_STATES = [
  'PROPOSED',
  'SCOPED',
  'APPLIED',
  'DEPLOYED',
  'FIXED_UNVERIFIED',
  'CLOSED_VERIFIED',
  'REVERTED',
  'BLOCKED',
] as const;

export type LaneState = (typeof LANE_STATES)[number];

const LANE_STATE_SET = new Set<string>(LANE_STATES);

export function isValidLaneState(value: string): value is LaneState {
  return LANE_STATE_SET.has(value);
}

export interface LaneResultV1 {
  schemaVersion: 1;
  type: 'wis.lane.result.v1';
  runId: string;
  laneId: string;
  siteUrl: string;
  state: LaneState;
  summary: string;
  score?: number;
  findingsCount?: number;
  evidence: Record<string, unknown>;
  allowedPaths?: string[];
  editedPaths?: string[];
  failureReason?: string;
  createdAt: string;
}

export interface CreateLaneResultInput {
  runId?: string;
  laneId: string;
  siteUrl: string;
  state: LaneState;
  summary: string;
  score?: number;
  findingsCount?: number;
  evidence: Record<string, unknown>;
  allowedPaths?: string[];
  editedPaths?: string[];
  failureReason?: string;
  createdAt?: string;
}

export function generateRunId(prefix = 'wis'): string {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const rand = crypto.randomBytes(3).toString('hex');
  return `${prefix}-${stamp}-${rand}`;
}

export function createLaneResult(input: CreateLaneResultInput): LaneResultV1 {
  if (!isValidLaneState(input.state)) {
    throw new Error(`Invalid LaneState: ${String(input.state)}`);
  }
  if (!input.laneId.trim()) {
    throw new Error('laneId is required.');
  }
  if (input.state === 'CLOSED_VERIFIED' && Object.keys(input.evidence).length === 0) {
    throw new Error('CLOSED_VERIFIED receipts must carry non-empty external or deterministic evidence.');
  }

  const result: LaneResultV1 = {
    schemaVersion: 1,
    type: 'wis.lane.result.v1',
    runId: input.runId ?? generateRunId(input.laneId),
    laneId: input.laneId,
    siteUrl: input.siteUrl,
    state: input.state,
    summary: input.summary,
    evidence: input.evidence,
    createdAt: input.createdAt ?? new Date().toISOString(),
  };

  if (input.score !== undefined) result.score = input.score;
  if (input.findingsCount !== undefined) result.findingsCount = input.findingsCount;
  if (input.allowedPaths !== undefined) result.allowedPaths = input.allowedPaths;
  if (input.editedPaths !== undefined) result.editedPaths = input.editedPaths;
  if (input.failureReason !== undefined) result.failureReason = input.failureReason;

  return result;
}

export function getLedgerPath(rootDir: string, stateDir = '.wis'): string {
  return path.join(path.resolve(rootDir), stateDir, 'receipts.jsonl');
}

export function appendReceipt(ledgerPath: string, receipt: LaneResultV1): void {
  const line = `${JSON.stringify(receipt)}\n`;
  // Append without following a symlinked ledger file
  writeTextFileSafe(ledgerPath, line, { append: true });
}

export function readReceipts(ledgerPath: string): LaneResultV1[] {
  if (!fs.existsSync(ledgerPath)) {
    return [];
  }
  const raw = fs.readFileSync(ledgerPath, 'utf8');
  const receipts: LaneResultV1[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        continue;
      }
      const rec = parsed as Record<string, unknown>;
      if (
        rec.schemaVersion === 1 &&
        rec.type === 'wis.lane.result.v1' &&
        typeof rec.state === 'string' &&
        isValidLaneState(rec.state) &&
        typeof rec.runId === 'string' &&
        rec.runId.trim().length > 0 &&
        typeof rec.laneId === 'string' &&
        rec.laneId.trim().length > 0 &&
        typeof rec.summary === 'string' &&
        typeof rec.createdAt === 'string' &&
        rec.createdAt.trim().length > 0
      ) {
        const evidence =
          rec.evidence && typeof rec.evidence === 'object' && !Array.isArray(rec.evidence)
            ? (rec.evidence as Record<string, unknown>)
            : {};
        const normalized: LaneResultV1 = {
          schemaVersion: 1,
          type: 'wis.lane.result.v1',
          runId: String(rec.runId),
          laneId: String(rec.laneId),
          siteUrl: typeof rec.siteUrl === 'string' ? rec.siteUrl : '',
          state: rec.state,
          summary: String(rec.summary),
          evidence,
          createdAt: String(rec.createdAt),
        };
        if (typeof rec.score === 'number' && Number.isFinite(rec.score)) {
          normalized.score = rec.score;
        }
        if (typeof rec.findingsCount === 'number' && Number.isFinite(rec.findingsCount)) {
          normalized.findingsCount = rec.findingsCount;
        }
        if (Array.isArray(rec.allowedPaths) && rec.allowedPaths.every((p) => typeof p === 'string')) {
          normalized.allowedPaths = rec.allowedPaths as string[];
        }
        if (Array.isArray(rec.editedPaths) && rec.editedPaths.every((p) => typeof p === 'string')) {
          normalized.editedPaths = rec.editedPaths as string[];
        }
        if (typeof rec.failureReason === 'string') {
          normalized.failureReason = rec.failureReason;
        }
        receipts.push(normalized);
      }
    } catch {
      // Skip corrupted lines rather than crashing dashboard readers
    }
  }
  return receipts;
}

export interface ReceiptSummary {
  total: number;
  byState: Record<LaneState, number>;
  latestByLane: Record<string, LaneResultV1>;
}

export function summarizeReceipts(receipts: LaneResultV1[]): ReceiptSummary {
  const byState: Record<LaneState, number> = {
    PROPOSED: 0,
    SCOPED: 0,
    APPLIED: 0,
    DEPLOYED: 0,
    FIXED_UNVERIFIED: 0,
    CLOSED_VERIFIED: 0,
    REVERTED: 0,
    BLOCKED: 0,
  };
  const latestByLane: Record<string, LaneResultV1> = {};

  for (const r of receipts) {
    byState[r.state] = (byState[r.state] ?? 0) + 1;
    const prev = latestByLane[r.laneId];
    if (!prev || r.createdAt >= prev.createdAt) {
      latestByLane[r.laneId] = r;
    }
  }

  return {
    total: receipts.length,
    byState,
    latestByLane,
  };
}
