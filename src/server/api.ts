import type {
  AgentRun,
  Finding as FindingRow,
  RepairAttempt,
  RepositoryIntel as IntelRow,
  Resurrection,
} from '@prisma/client';
import { NextResponse } from 'next/server';
import type { AttemptRecord } from '@/engine/core/types';
import type { ResurrectionReport } from '@/engine/report';
import type { AgentRunRecord, Finding } from '@/engine/intel/types';
import type { JobIntelView, JobSnapshot, JobSummary } from '@/lib/types';
import { JOB_ID_RE } from '@/lib/types';

export function jsonError(status: number, code: string, message: string, headers?: Record<string, string>) {
  return NextResponse.json({ error: { code, message } }, { status, headers });
}

export function validJobId(id: string): boolean {
  return JOB_ID_RE.test(id);
}

const MAX_DIFF_CHARS = 200_000;

export function toAttempt(a: RepairAttempt): AttemptRecord {
  return {
    seq: a.seq,
    ...(a.project ? { project: a.project } : {}),
    issueKind: a.issueKind as AttemptRecord['issueKind'],
    fingerprint: a.fingerprint,
    strategyId: a.strategyId,
    title: a.title,
    rationale: a.rationale,
    status: a.status,
    reason: a.reason ?? undefined,
    files: a.files,
    diff: a.diff
      ? a.diff.length > MAX_DIFF_CHARS
        ? a.diff.slice(0, MAX_DIFF_CHARS) + '\n… diff truncated; download the patch for the full content …\n'
        : a.diff
      : undefined,
    verification: (a.verification ?? undefined) as AttemptRecord['verification'],
    durationMs: a.durationMs,
  };
}

/** Relations loaded for a snapshot; bounded so huge jobs stay cheap to render. */
export const SNAPSHOT_INCLUDE = {
  attempts: true,
  intel: true,
  findings: { take: 500 },
  agentRuns: { orderBy: { seq: 'asc' as const }, take: 1000 },
};

const SEV: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

export function toFinding(f: FindingRow): Finding {
  return {
    fingerprint: f.fingerprint,
    rule: f.rule,
    category: f.category as Finding['category'],
    severity: f.severity as Finding['severity'],
    confidence: f.confidence as Finding['confidence'],
    title: f.title,
    ...(f.project !== null ? { project: f.project } : {}),
    ...(f.package !== null ? { package: f.package } : {}),
    ...(f.file !== null ? { file: f.file } : {}),
    ...(f.line !== null ? { line: f.line } : {}),
    evidence: f.evidence,
    rootCause: f.rootCause,
    ...(f.reproduction !== null ? { reproduction: f.reproduction } : {}),
    suggestedRepair: f.suggestedRepair,
    autoRepairSafe: f.autoRepairSafe,
    source: f.source as Finding['source'],
    status: f.status as Finding['status'],
    references: f.references,
  };
}

export function toAgentRun(a: AgentRun): AgentRunRecord {
  return {
    seq: a.seq,
    role: a.role as AgentRunRecord['role'],
    kind: a.kind as AgentRunRecord['kind'],
    status: a.status as AgentRunRecord['status'],
    summary: a.summary,
    ...(a.model ? { model: a.model } : {}),
    ...(a.fingerprint ? { fingerprint: a.fingerprint } : {}),
    ...(a.promptTokens !== null ? { promptTokens: a.promptTokens } : {}),
    ...(a.completionTokens !== null ? { completionTokens: a.completionTokens } : {}),
    durationMs: a.durationMs,
  };
}

export function toIntelView(
  intel: IntelRow | null | undefined,
  findings: FindingRow[] = [],
  agents: AgentRun[] = [],
): JobIntelView | null {
  if (!intel && agents.length === 0) return null;
  return {
    summary: (intel?.summary ?? null) as unknown as JobIntelView['summary'],
    coverage: (intel?.coverage ?? null) as unknown as JobIntelView['coverage'],
    inventory: (intel?.inventory ?? null) as unknown as JobIntelView['inventory'],
    architecture: (intel?.architecture ?? null) as unknown as JobIntelView['architecture'],
    plan: (intel?.plan ?? null) as unknown as JobIntelView['plan'],
    findings: findings
      .map(toFinding)
      .sort(
        (a, b) =>
          (SEV[a.severity] ?? 9) - (SEV[b.severity] ?? 9) || a.fingerprint.localeCompare(b.fingerprint),
      ),
    agents: agents.map(toAgentRun).sort((a, b) => a.seq - b.seq),
  };
}

export function toSnapshot(
  job: Resurrection & {
    attempts: RepairAttempt[];
    intel?: IntelRow | null;
    findings?: FindingRow[];
    agentRuns?: AgentRun[];
  },
  viewerId: string | null = null,
): JobSnapshot {
  return {
    id: job.id,
    repoUrl: job.repoUrl,
    owner: job.owner,
    name: job.name,
    status: job.status,
    health: job.health,
    heartbeat: job.heartbeat,
    currentStage: (job.currentStage as JobSnapshot['currentStage']) ?? null,
    commitSha: job.commitSha,
    commitDate: job.commitDate?.toISOString() ?? null,
    runtime: job.runtime,
    errorCode: job.errorCode,
    errorMessage: job.errorMessage,
    createdAt: job.createdAt.toISOString(),
    startedAt: job.startedAt?.toISOString() ?? null,
    finishedAt: job.finishedAt?.toISOString() ?? null,
    report: (job.report ?? null) as ResurrectionReport | null,
    attempts: job.attempts.sort((x, y) => x.seq - y.seq).map(toAttempt),
    hasPatch: Boolean(job.patch && job.patch.length > 0),
    ecosystem: job.ecosystem,
    packageManager: job.packageManager,
    analysis: (job.analysis ?? null) as JobSnapshot['analysis'],
    baseline: (job.baseline ?? null) as JobSnapshot['baseline'],
    publishMode: job.publishMode,
    owned: job.ownerId !== null && job.ownerId === viewerId,
    options: { deepAnalysis: job.deepAnalysis, autoRepair: job.autoRepair },
    intel: toIntelView(job.intel, job.findings, job.agentRuns),
  };
}

export function toSummary(
  job: Pick<
    Resurrection,
    'id' | 'owner' | 'name' | 'status' | 'health' | 'heartbeat' | 'createdAt' | 'finishedAt'
  >,
): JobSummary {
  return {
    id: job.id,
    owner: job.owner,
    name: job.name,
    status: job.status,
    health: job.health,
    heartbeat: job.heartbeat,
    createdAt: job.createdAt.toISOString(),
    finishedAt: job.finishedAt?.toISOString() ?? null,
  };
}
