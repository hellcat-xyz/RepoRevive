import { Prisma, type PrismaClient } from '@prisma/client';
import type { AttemptRecord, JobStatus } from '@/engine/core/types';
import type { JobReporter, JobUpdate } from '@/engine/pipeline';
import { canRestart, RUNNING_STATUSES, TERMINAL_STATUSES } from '@/engine/core/state';
import type { AgentRunRecord, RepositoryIntel } from '@/engine/intel/types';

import { JOB_SETTING_DEFAULTS } from '@/lib/job-settings';

export const MAX_JOB_RETRIES = 1;

function json(v: unknown): Prisma.InputJsonValue | undefined {
  return v === undefined ? undefined : (JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue);
}

export async function createJob(
  db: PrismaClient,
  input: {
    repoUrl: string;
    owner: string;
    name: string;
    clientIp: string | null;
    ownerId?: string | null;
    publishMode?: 'PATCH_ONLY' | 'REVIEW_PR' | 'AUTO_PR';
    allowPartialPublish?: boolean;
    allowForkPublish?: boolean;
    deepAnalysis?: boolean;
    autoRepair?: boolean;
    /** SHA-256 of the anonymous cancel capability (see job-capability.ts). */
    cancelTokenHash?: string | null;
  },
) {
  return db.resurrection.create({
    data: {
      repoUrl: input.repoUrl,
      owner: input.owner,
      name: input.name,
      clientIp: input.clientIp,
      ownerId: input.ownerId ?? null,
      publishMode: input.publishMode ?? JOB_SETTING_DEFAULTS.publishMode,
      allowPartialPublish: input.allowPartialPublish ?? JOB_SETTING_DEFAULTS.allowPartial,
      allowForkPublish: input.allowForkPublish ?? JOB_SETTING_DEFAULTS.allowFork,
      deepAnalysis: input.deepAnalysis ?? JOB_SETTING_DEFAULTS.deepAnalysis,
      autoRepair: input.autoRepair ?? JOB_SETTING_DEFAULTS.autoRepair,
      cancelTokenHash: input.cancelTokenHash ?? null,
    },
    select: { id: true },
  });
}

/** Atomically claim the oldest queued job. Safe with many workers (row lock + SKIP LOCKED). */
export async function claimNextJob(db: PrismaClient, workerId: string): Promise<{ id: string } | null> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    UPDATE "Resurrection" SET "lockedBy" = ${workerId}, "lockedAt" = now(), "startedAt" = now(), "updatedAt" = now()
    WHERE id = (
      SELECT id FROM "Resurrection"
      WHERE status = 'QUEUED' AND "lockedBy" IS NULL
      ORDER BY "createdAt" ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING id`;
  return rows[0] ?? null;
}

/** Heartbeat the lock so other workers can tell this job is alive. */
export async function touchLock(db: PrismaClient, jobId: string, workerId: string) {
  await db.resurrection.updateMany({
    where: { id: jobId, lockedBy: workerId },
    data: { lockedAt: new Date() },
  });
}

/**
 * Jobs whose worker died mid-run (or was shut down). A job with a pending cancel request is cancelled.
 * Otherwise it is restarted from scratch once (`MAX_JOB_RETRIES`): back to QUEUED with its settings untouched,
 * earlier attempts, findings, agent runs, analysis and derived columns cleared, so the fresh run cannot mix
 * with partial, untrusted sandbox state. Events are kept (the sequence continues) and a log line records the
 * restart. Jobs that already used their retry are failed. Every update is guarded by status and lock, so two
 * recovering workers cannot both act on the same job.
 */
export async function recoverStaleJobs(
  db: PrismaClient,
  staleAfterMs: number,
  maxRetries = MAX_JOB_RETRIES,
): Promise<{ requeued: number; failed: number; cancelled: number }> {
  const cutoff = new Date(Date.now() - staleAfterMs);
  const staleWhere = { OR: [{ lockedAt: { lt: cutoff } }, { lockedAt: null }] };
  const stale = await db.resurrection.findMany({
    where: { status: { in: [...RUNNING_STATUSES] }, ...staleWhere },
    select: { id: true, status: true, retryCount: true, cancelRequested: true },
  });
  let requeued = 0;
  let failed = 0;
  let cancelled = 0;
  for (const job of stale) {
    const guard = { id: job.id, status: job.status, ...staleWhere };
    if (job.cancelRequested) {
      const r = await db.resurrection.updateMany({
        where: guard,
        data: {
          status: 'CANCELLED',
          health: 'UNRECOVERABLE',
          errorCode: 'CANCELLED',
          errorMessage: 'The resurrection was cancelled.',
          finishedAt: new Date(),
          lockedBy: null,
        },
      });
      cancelled += r.count;
      continue;
    }
    if (canRestart(job.status, job.retryCount, maxRetries)) {
      const seq = await maxEventSeq(db, job.id);
      const [, , , , r] = await db.$transaction([
        db.repairAttempt.deleteMany({ where: { resurrectionId: job.id } }),
        db.finding.deleteMany({ where: { resurrectionId: job.id } }),
        db.agentRun.deleteMany({ where: { resurrectionId: job.id } }),
        db.repositoryIntel.deleteMany({ where: { resurrectionId: job.id } }),
        db.resurrection.updateMany({
          where: guard,
          data: {
            status: 'QUEUED',
            health: 'DEAD',
            heartbeat: 0,
            currentStage: null,
            lockedBy: null,
            lockedAt: null,
            retryCount: { increment: 1 },
            report: Prisma.DbNull,
            analysis: Prisma.DbNull,
            baseline: Prisma.DbNull,
            final: Prisma.DbNull,
            patch: null,
            runtime: null,
            errorCode: null,
            errorMessage: null,
            finishedAt: null,
          },
        }),
        db.jobEvent.create({
          data: {
            resurrectionId: job.id,
            seq: seq + 1,
            type: 'log',
            level: 'warn',
            message:
              'The worker stopped while this resurrection was running. Restarting it from a fresh clone.',
            data: { source: 'engine' },
          },
        }),
      ]);
      requeued += r.count;
    } else {
      const r = await db.resurrection.updateMany({
        where: guard,
        data: {
          status: 'FAILED',
          health: 'UNRECOVERABLE',
          errorCode: 'WORKER_INTERRUPTED',
          errorMessage:
            'The worker stopped while this resurrection was running (already restarted once). Please start it again.',
          finishedAt: new Date(),
          lockedBy: null,
        },
      });
      failed += r.count;
    }
  }
  // Claimed but never started: release back to the queue.
  await db.resurrection.updateMany({
    where: { status: 'QUEUED', lockedBy: { not: null }, lockedAt: { lt: cutoff } },
    data: { lockedBy: null, lockedAt: null },
  });
  return { requeued, failed, cancelled };
}

/** Backwards-compatible wrapper: number of jobs that were restarted, failed or cancelled. */
export async function failStaleJobs(db: PrismaClient, staleAfterMs: number): Promise<number> {
  const r = await recoverStaleJobs(db, staleAfterMs);
  return r.requeued + r.failed + r.cancelled;
}

export async function maxEventSeq(db: PrismaClient, jobId: string): Promise<number> {
  const r = await db.jobEvent.aggregate({ where: { resurrectionId: jobId }, _max: { seq: true } });
  return r._max.seq ?? 0;
}

export class PrismaJobReporter implements JobReporter {
  constructor(
    private readonly db: PrismaClient,
    private readonly jobId: string,
  ) {}

  async update(f: JobUpdate): Promise<void> {
    const data: Prisma.ResurrectionUpdateInput = {
      status: f.status,
      health: f.health,
      heartbeat: f.heartbeat === undefined ? undefined : Math.round(f.heartbeat),
      currentStage: f.currentStage,
      commitSha: f.commitSha,
      commitDate: f.commitDate,
      runtime: f.runtime,
      analysis: json(f.analysis),
      ecosystem: f.ecosystem,
      packageManager: f.packageManager,
      baseline: json(f.baseline),
      final: json(f.final),
      report: json(f.report),
      patch: f.patch,
      errorCode: f.errorCode,
      errorMessage: f.errorMessage,
    };
    if (f.status && TERMINAL_STATUSES.has(f.status as JobStatus)) {
      data.finishedAt = new Date();
      data.lockedBy = null;
    }
    await this.db.resurrection.update({ where: { id: this.jobId }, data });
  }

  async saveAttempt(a: AttemptRecord): Promise<void> {
    await this.db.repairAttempt.create({
      data: {
        resurrectionId: this.jobId,
        seq: a.seq,
        project: a.project ?? null,
        issueKind: a.issueKind,
        fingerprint: a.fingerprint,
        strategyId: a.strategyId,
        title: a.title,
        rationale: a.rationale,
        status: a.status,
        reason: a.reason,
        files: a.files,
        diff: a.diff,
        verification: json(a.verification),
        durationMs: Math.round(a.durationMs),
      },
    });
  }

  async saveIntel(intel: RepositoryIntel): Promise<void> {
    const data = {
      inventory: json(intel.inventory)!,
      architecture: intel.architecture ? json(intel.architecture) : Prisma.DbNull,
      coverage: json(intel.coverage)!,
      plan: intel.plan ? json(intel.plan) : Prisma.DbNull,
      summary: json(intel.summary)!,
    };
    await this.db.repositoryIntel.upsert({
      where: { resurrectionId: this.jobId },
      create: { resurrectionId: this.jobId, ...data },
      update: data,
    });
    // Findings: upsert by (job, fingerprint) so repeated saves (status updates) never duplicate rows.
    for (const f of intel.findings) {
      const row = {
        rule: f.rule,
        category: f.category,
        severity: f.severity,
        confidence: f.confidence,
        title: f.title.slice(0, 500),
        project: f.project ?? null,
        package: f.package ?? null,
        file: f.file ?? null,
        line: f.line ?? null,
        evidence: f.evidence.slice(0, 4000),
        rootCause: f.rootCause,
        reproduction: f.reproduction ?? null,
        suggestedRepair: f.suggestedRepair,
        autoRepairSafe: f.autoRepairSafe,
        source: f.source,
        status: f.status,
        references: f.references ?? [],
      };
      await this.db.finding.upsert({
        where: { resurrectionId_fingerprint: { resurrectionId: this.jobId, fingerprint: f.fingerprint } },
        create: { resurrectionId: this.jobId, fingerprint: f.fingerprint, ...row },
        update: row,
      });
    }
  }

  async saveAgentRun(r: AgentRunRecord): Promise<void> {
    await this.db.agentRun.create({
      data: {
        resurrectionId: this.jobId,
        seq: r.seq,
        role: r.role,
        kind: r.kind,
        status: r.status,
        summary: r.summary,
        model: r.model ?? null,
        fingerprint: r.fingerprint ?? null,
        promptTokens: r.promptTokens ?? null,
        completionTokens: r.completionTokens ?? null,
        durationMs: Math.round(r.durationMs),
      },
    });
  }
}
