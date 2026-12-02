import { hostname } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { HttpGoProxyRegistry } from '@/engine/ecosystems/go/registry-http';
import { HttpCratesRegistry } from '@/engine/ecosystems/rust/registry-http';
import { HttpMavenRegistry } from '@/engine/ecosystems/maven/registry-http';
import { HttpPypiRegistry } from '@/engine/ecosystems/python/registry-http';
import { HttpNpmRegistry } from '@/engine/ecosystems/npm/registry-http';
import { OsvVulnerabilityDatabase } from '@/engine/intel/osv-http';
import { redactSecrets } from '@/engine/intel/secrets';
import { BudgetedLlm, LlmBudget } from '@/engine/llm/budget';
import { OpenAiCompatibleClient } from '@/engine/llm/openai-client';
import { type JobReporter, ResurrectionPipeline } from '@/engine/pipeline';
import { GitHubUpstreamResolver } from '@/engine/upstream/github-http';
import { parseGitHubUrl } from '@/lib/github';
import { DockerSandbox } from '@/sandbox/docker-sandbox';
import { exposureTargets, exposureVerdict } from '@/sandbox/network-exposure';
import { config } from '@/server/config';
import { pipelineConfigFor } from '@/server/job-config';
import { prisma } from '@/server/db';
import { DbEventSink } from '@/server/event-sink';
import { afterJob, processPublications } from '@/server/publication-worker';
import { claimNextJob, maxEventSeq, PrismaJobReporter, recoverStaleJobs, touchLock } from '@/server/jobs';

const cfg = config();
const workerId = `${hostname()}-${process.pid}-${randomBytes(3).toString('hex')}`;
const POLL_MS = 1500;
const LOCK_TOUCH_MS = 30_000;
const CANCEL_POLL_MS = 3_000;
const STALE_AFTER_MS = 3 * 60_000;

const running = new Map<string, Promise<void>>();
let stopping = false;
/** Sandboxes of running jobs, so a stopping worker can kill their containers. */
const sandboxes = new Map<string, DockerSandbox>();
/** Jobs handed back for recovery: their pipeline may still be unwinding, but must not write anything. */
const abandoned = new Set<string>();

/** A reporter that goes silent once its job was handed back for recovery (worker shutdown). */
function guardReporter(inner: PrismaJobReporter, jobId: string): JobReporter {
  const live = () => !abandoned.has(jobId);
  return {
    update: async (f) => (live() ? inner.update(f) : undefined),
    saveAttempt: async (a) => (live() ? inner.saveAttempt(a) : undefined),
    saveIntel: async (i) => (live() ? inner.saveIntel(i) : undefined),
    saveAgentRun: async (r) => (live() ? inner.saveAgentRun(r) : undefined),
  };
}

const registry = new HttpNpmRegistry();
const registries = {
  python: new HttpPypiRegistry(),
  rust: new HttpCratesRegistry(),
  go: new HttpGoProxyRegistry(),
  maven: new HttpMavenRegistry(),
};
const upstream = new GitHubUpstreamResolver({ token: cfg.githubToken });
const vulnerabilities = cfg.vulnDb === 'osv' ? new OsvVulnerabilityDatabase() : null;
const RECOVER_EVERY_MS = 60_000;
let lastRecovery = 0;

/** A fresh client per job so the request/token budget and usage are counted per job. */
function jobLlm(): BudgetedLlm | null {
  if (!cfg.llm) return null;
  const budget = new LlmBudget(cfg.llmBudget);
  return new BudgetedLlm(
    new OpenAiCompatibleClient({ ...cfg.llm, onUsage: (u) => budget.addTokens(u) }),
    budget,
  );
}

async function runJob(jobId: string): Promise<void> {
  const job = await prisma.resurrection.findUniqueOrThrow({ where: { id: jobId } });
  const parsed = parseGitHubUrl(job.repoUrl);
  const reporter = guardReporter(new PrismaJobReporter(prisma, jobId), jobId);
  if (!parsed.ok) {
    await reporter.update({
      status: 'FAILED',
      health: 'UNRECOVERABLE',
      errorCode: 'INVALID_URL',
      errorMessage: parsed.error,
    });
    return;
  }

  const jobDir = path.join(cfg.dataDir, 'jobs', jobId);
  const sandbox = new DockerSandbox({ jobId, ...cfg.sandbox });
  sandboxes.set(jobId, sandbox);
  // A restarted job must not see files left by an earlier, interrupted run.
  await sandbox
    .removeDir(jobDir)
    .catch((err: unknown) => console.error(`[worker] ${jobId} could not clear the previous workspace`, err));
  const llm = jobLlm();
  const sink = new DbEventSink(prisma, jobId, await maxEventSeq(prisma, jobId));
  const lockTimer = setInterval(
    () => void touchLock(prisma, jobId, workerId).catch(() => undefined),
    LOCK_TOUCH_MS,
  );
  const cancelRequested = async () =>
    Boolean(
      (await prisma.resurrection.findUnique({ where: { id: jobId }, select: { cancelRequested: true } }))
        ?.cancelRequested,
    );
  // A cancel must not wait for a long install to finish: kill this job's containers as soon as it is seen.
  const cancelTimer = setInterval(() => {
    if (sandbox.isCancelled) return;
    void cancelRequested()
      .then(async (yes) => {
        if (!yes) return;
        console.info(`[worker] ${jobId} cancel requested; stopping its containers`);
        await sandbox.cancel();
      })
      .catch(() => undefined);
  }, CANCEL_POLL_MS);

  const pipeline = new ResurrectionPipeline(
    {
      sandbox,
      registry,
      registries,
      upstream,
      vulnerabilities,
      llm,
      sink,
      reporter,
      // Only an explicit user cancel stops a job. A stopping worker hands its jobs back for recovery instead.
      isCancelled: cancelRequested,
    },
    pipelineConfigFor(job, cfg),
  );

  try {
    const outcome = await pipeline.run({ jobId, repo: parsed.repo, jobDir });
    await sink.flush();
    await afterJob(prisma, cfg.github, jobId, outcome);
    console.info(
      `[worker] ${jobId} ${parsed.repo.owner}/${parsed.repo.name}: ${outcome.status} / ${outcome.health}`,
    );
  } catch (err) {
    console.error(`[worker] ${jobId} crashed`, err);
    await reporter
      .update({
        status: 'FAILED',
        health: 'UNRECOVERABLE',
        errorCode: 'INTERNAL',
        errorMessage: redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 2000),
      })
      .catch(() => undefined);
  } finally {
    clearInterval(lockTimer);
    clearInterval(cancelTimer);
    sandboxes.delete(jobId);
    await sink.flush();
    await sandbox.reap().catch(() => undefined);
    await sandbox
      .removeDir(jobDir)
      .catch((err: unknown) => console.error(`[worker] ${jobId} workspace cleanup failed`, err));
  }
}

async function loop() {
  while (!stopping) {
    try {
      while (running.size < cfg.workerConcurrency && !stopping) {
        const claimed = await claimNextJob(prisma, workerId);
        if (!claimed) break;
        console.info(`[worker] claimed ${claimed.id}`);
        const p = runJob(claimed.id).finally(() => running.delete(claimed.id));
        running.set(claimed.id, p);
      }
    } catch (err) {
      console.error('[worker] poll failed', err);
    }
    if (Date.now() - lastRecovery > RECOVER_EVERY_MS) {
      lastRecovery = Date.now();
      await recoverStaleJobs(prisma, STALE_AFTER_MS)
        .then(
          (r) =>
            r.requeued + r.failed + r.cancelled > 0 &&
            console.warn(
              `[worker] recovered stale jobs: ${r.requeued} restarted, ${r.failed} failed, ${r.cancelled} cancelled`,
            ),
        )
        .catch((err: unknown) => console.error('[worker] recovery failed', err));
    }
    try {
      await processPublications(prisma, cfg.github, workerId);
    } catch (err) {
      console.error('[worker] publication poll failed', err);
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

/** Refuse to run untrusted install scripts when they could reach the database or cloud metadata (see network-exposure.ts). */
async function networkPreflight() {
  const probe = new DockerSandbox({ jobId: 'preflight', ...cfg.sandbox });
  const verdict = exposureVerdict(
    await probe.probeTcp(exposureTargets(cfg.databaseUrl)),
    cfg.allowExposedServices,
  );
  if (!verdict.ok) throw new Error(verdict.message);
  if (verdict.exposed.length) console.warn(`[worker] ${verdict.message}`);
  else console.info(`[worker] ${verdict.message}`);
}

async function main() {
  await DockerSandbox.assertAvailable();
  await networkPreflight();
  await fs.mkdir(path.join(cfg.dataDir, 'jobs'), { recursive: true });
  const stale = await recoverStaleJobs(prisma, STALE_AFTER_MS);
  lastRecovery = Date.now();
  if (stale.requeued + stale.failed + stale.cancelled)
    console.warn(
      `[worker] interrupted jobs: ${stale.requeued} restarted, ${stale.failed} failed, ${stale.cancelled} cancelled`,
    );
  console.info(
    `[worker] ${workerId} ready (concurrency ${cfg.workerConcurrency}, AI agents ${cfg.llm ? 'on' : 'off'}, vulnerability DB ${cfg.vulnDb})`,
  );
  await loop();
}

async function shutdown(signal: string) {
  if (stopping) process.exit(1);
  stopping = true;
  console.info(
    `[worker] ${signal} received; waiting up to ${cfg.shutdownGraceMs / 1000}s for ${running.size} running job(s)…`,
  );
  await Promise.race([
    Promise.allSettled(running.values()),
    new Promise((r) => setTimeout(r, cfg.shutdownGraceMs)),
  ]);
  // Jobs still running are handed back, not cancelled: kill their containers, silence their reporters and
  // release the lock so recovery restarts them from a fresh clone (or cancels them if a cancel is pending).
  for (const jobId of running.keys()) {
    abandoned.add(jobId);
    await sandboxes
      .get(jobId)
      ?.reap()
      .catch(() => undefined);
    await prisma.resurrection
      .updateMany({ where: { id: jobId, lockedBy: workerId }, data: { lockedBy: null, lockedAt: null } })
      .catch((err: unknown) => console.error(`[worker] could not release ${jobId}`, err));
    console.info(`[worker] ${jobId} handed back for recovery`);
  }
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

main().catch(async (err) => {
  console.error('[worker] fatal', err);
  await prisma.$disconnect();
  process.exit(1);
});
