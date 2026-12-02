import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { RepoRef } from '@/lib/github';
import { analyzeWorkflow, isValidYaml } from './ci/github-actions';
import { ResurrectionError, toResurrectionError } from './core/errors';
import { createGitPatch, patchRefusal } from './core/patch';
import { aggregateHealth, prefixPath } from './core/projects';
import type {
  Clock,
  EventSink,
  LlmClient,
  PackageRegistry,
  PipelineEvent,
  Sandbox,
  UpstreamResolver,
} from './core/ports';
import { systemClock } from './core/ports';
import { healthForStatus, JobStateMachine } from './core/state';
import type {
  AttemptRecord,
  CheckResult,
  FileEdit,
  FixProposal,
  Health,
  Issue,
  JobStatus,
  RuntimeProbeResult,
  RuntimeSelection,
  StageName,
  VerificationResult,
} from './core/types';
import { checkRegressions, probePaths, projectExtraVerification } from './extra-verification';
import { STEP_NAMES } from './core/types';
import { computeHealth, computeStaticHealth, decideAcceptance, summarizeSteps } from './core/verification';
import { type FileChange, Workspace } from './core/workspace';
import { discoverProjects, ECOSYSTEMS } from './ecosystems';
import { listWorkflows } from './ecosystems/shared';
import type { Ecosystem, FixStrategy, ProjectAnalysis, StrategyContext } from './ecosystems/types';
import { ISSUE_EXPLANATIONS, SUGGESTION_ONLY } from './explanations';
import { BudgetedLlm } from './llm/budget';
import { llmSourceFix } from './llm/llm-strategy';
import {
  buildReport,
  detectionSummary,
  type ReportDetection,
  type ReportProjectInput,
  type ResurrectionReport,
  summarizeVerification,
} from './report';
import { Verifier } from './verifier';
import { analyzeRepository, EXECUTABLE_PACKAGE_MANAGERS, repositorySummary } from './intel/analyze';
import type { OsvEcosystem } from './intel/lockfiles';
import { buildRepairPlan, applyAttempts, sortByPlan } from './intel/plan';
import { redactSecrets } from './intel/secrets';
import { finalFindingStatus } from './intel/status';
import type { AgentRunRecord, RepositoryIntel } from './intel/types';
import { VulnerabilityLookup } from './intel/vulns';
import { FindingTracker } from './intel/finding-issues';
import { envExampleKeys } from './intel/rules';
import type { VulnerabilityDatabase } from './core/ports';
import type { StrategyIntel } from './ecosystems/types';
import type { GraphResult } from './intel/graph';

/** OSV ecosystem checked for each runtime ecosystem (one per adapter, so strategies never cross). */
const OSV_ECOSYSTEM: Record<string, OsvEcosystem> = {
  npm: 'npm',
  python: 'PyPI',
  rust: 'crates.io',
  go: 'Go',
  maven: 'Maven',
};

export interface AnalysisLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  timeBudgetMs: number;
}

export const DEFAULT_ANALYSIS_LIMITS: AnalysisLimits = {
  maxFiles: 20_000,
  maxFileBytes: 512 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
  timeBudgetMs: 120_000,
};

/** Redacts secrets from log lines before they reach any sink (database, UI, report). */
class RedactingSink implements EventSink {
  constructor(private readonly inner: EventSink) {}
  emit(event: PipelineEvent): void {
    // Every event's message is redacted; structured payloads (issues, attempts, findings) are redacted at their source.
    this.inner.emit({ ...event, message: redactSecrets(event.message) });
  }
  flush(): Promise<void> {
    return this.inner.flush?.() ?? Promise.resolve();
  }
}

export const CLONE_IMAGE = 'node:22';

export interface PipelineConfig {
  maxAttempts: number;
  jobTimeoutMs: number;
  cloneTimeoutMs: number;
  timeouts: { install: number; build: number; test: number };
  networkForBuild: boolean;
  /** Maximum number of projects verified in one multi-project repository. Defaults to 4. */
  maxProjects?: number;
  /** Most AI proposals offered for one issue. Defaults to 3. */
  llmMaxPerIssue?: number;
  /** Architecture graph, security rules and vulnerability lookups. Defaults to true. */
  deepAnalysis?: boolean;
  /** Apply and verify fixes. When false the job only analyses and records the baseline. Defaults to true. */
  autoRepair?: boolean;
  analysis?: Partial<AnalysisLimits>;
  /** Most distinct files the kept fixes of one job may change. Defaults to 50. */
  maxFilesModified?: number;
  /** Largest total diff (bytes) of kept fixes in one job. Defaults to 1 MB. */
  maxPatchBytes?: number;
  /** VULN_DB=off: report the vulnerability check as disabled. */
  vulnDbDisabled?: boolean;
  /** Optional runtime probe after the final verification (Node.js projects with a start script). */
  runtimeVerification?: { enabled: boolean; startupTimeoutMs: number };
}

export interface JobUpdate {
  status?: JobStatus;
  health?: Health;
  heartbeat?: number;
  currentStage?: StageName;
  commitSha?: string;
  commitDate?: Date;
  runtime?: string;
  analysis?: unknown;
  ecosystem?: string;
  packageManager?: string;
  baseline?: unknown;
  final?: unknown;
  report?: ResurrectionReport;
  patch?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface JobReporter {
  update(fields: JobUpdate): Promise<void>;
  saveAttempt(attempt: AttemptRecord): Promise<void>;
  /** Persist repository intelligence (inventory, architecture, findings, plan). Called more than once. */
  saveIntel?(intel: RepositoryIntel): Promise<void>;
  saveAgentRun?(run: AgentRunRecord): Promise<void>;
}

export interface PipelineDeps {
  sandbox: Sandbox;
  registry: PackageRegistry;
  /** Per-ecosystem registries (e.g. PyPI, crates.io); falls back to `registry`. */
  registries?: Record<string, PackageRegistry>;
  llm: LlmClient | null;
  /** Optional read-only GitHub lookups used by strategies that repair broken upstream downloads. */
  upstream?: UpstreamResolver | null;
  /** Vulnerability database (OSV). Null/absent: dependency advisories are not checked. */
  vulnerabilities?: VulnerabilityDatabase | null;
  sink: EventSink;
  reporter: JobReporter;
  clock?: Clock;
  ecosystems?: Ecosystem[];
  isCancelled?: () => Promise<boolean>;
}

export interface PipelineInput {
  jobId: string;
  repo: RepoRef;
  /** Host directory owned by this job. The pipeline creates `repo/` and `cache/` inside it. */
  jobDir: string;
  /** Skip cloning (tests): the repository is already in `<jobDir>/repo`. */
  preCloned?: { commitSha: string; commitDate: string | null };
}

export interface PipelineOutcome {
  status: 'COMPLETED' | 'FAILED' | 'CANCELLED';
  health: Health;
  report: ResurrectionReport;
  patch: string;
  attempts: AttemptRecord[];
  /** Root workspace (sub-project workspaces track their own changes; use `changes` for the full list). */
  workspace: Workspace | null;
  /** Every kept change in the repository, root-relative. The patch and any pull request are built from this. */
  changes: FileChange[];
}

/** Ecosystem-neutral base env for sandbox commands. Ecosystems add their own via `sandboxEnv`. */
const SANDBOX_ENV: Record<string, string> = { CI: 'true', FORCE_COLOR: '0' };

/** Errors that stop the whole job even when other projects could continue. */
const JOB_FATAL_CODES: ReadonlySet<string> = new Set(['CANCELLED', 'DOCKER_UNAVAILABLE', 'JOB_TIMEOUT']);

/** One project (the root, or a sub-folder) being resurrected inside a job. */
interface ProjectRun {
  /** Folder relative to the repository root; empty for the root project. */
  folder: string;
  ws: Workspace;
  eco: Ecosystem;
  /** Why this ecosystem was chosen (confidence and evidence of every candidate). */
  detection?: ReportDetection;
  analysis: ProjectAnalysis | null;
  verifier: Verifier | null;
  baseline: VerificationResult | null;
  state: VerificationResult | null;
  final: VerificationResult | null;
  error: ResurrectionError | null;
  notRun?: string;
  /** Additional checks (type check, lint, vet) at baseline and at the end. */
  baselineChecks?: CheckResult[];
  finalChecks?: CheckResult[];
  /** Runtime probe after the final verification (only with runtime verification on). */
  probe?: RuntimeProbeResult | null;
}

/** Tags log lines from a project's verifier with its folder so the Terminal shows which project ran. */
class ProjectSink implements EventSink {
  constructor(
    private readonly inner: EventSink,
    private readonly folder: string,
  ) {}
  emit(event: PipelineEvent): void {
    this.inner.emit(
      event.type === 'log' && this.folder
        ? { ...event, message: `[${this.folder}] ${event.message}` }
        : event,
    );
  }
}

/** Stable identity of a proposal's edits, so a re-worded but identical proposal is not tried twice. */
export function editsKey(edits: FileEdit[]): string {
  const h = createHash('sha256');
  for (const e of [...edits].sort((a, b) => a.path.localeCompare(b.path)))
    h.update(`${e.path}\0${e.content === null ? '<delete>' : e.content}\0`);
  return h.digest('hex');
}

function meanScore(values: (number | undefined)[]): number {
  const v = values.filter((x): x is number => typeof x === 'number');
  return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : 0;
}

function sortIssues(issues: Issue[]): Issue[] {
  return sortByPlan(issues);
}

export class ResurrectionPipeline {
  private readonly deps: PipelineDeps;
  private readonly clock: Clock;
  private readonly sm = new JobStateMachine('QUEUED');
  private readonly attempts: AttemptRecord[] = [];
  private readonly agents: AgentRunRecord[] = [];
  private readonly startedAt: number;
  private heartbeat = 0;
  /** Folder of the project currently being processed ("" for the root project or job-level work). */
  private folder = '';
  /** Outcome detail of reverted attempts by seq, shown to the AI strategy on the next try. */
  private readonly attemptDetail = new Map<number, string>();
  private intel: RepositoryIntel | null = null;
  private graph: GraphResult | null = null;
  private vulnLookup: VulnerabilityLookup | null = null;
  /** Repository paths changed by kept fixes, and the total size of their diffs (budgets). */
  private readonly keptFiles = new Set<string>();
  private keptPatchBytes = 0;
  private readonly limitsReached = new Set<string>();

  constructor(
    deps: PipelineDeps,
    private readonly config: PipelineConfig,
  ) {
    this.deps = { ...deps, sink: new RedactingSink(deps.sink) };
    this.clock = deps.clock ?? systemClock;
    this.startedAt = this.clock.now();
  }

  // ------------------------------------------------------------------ helpers

  private async agent(run: Omit<AgentRunRecord, 'seq'>): Promise<void> {
    const rec: AgentRunRecord = {
      ...run,
      seq: this.agents.length + 1,
      summary: redactSecrets(run.summary).slice(0, 2000),
    };
    this.agents.push(rec);
    this.deps.sink.emit({ type: 'agent', agent: rec, message: `${rec.role}: ${rec.summary.slice(0, 300)}` });
    await this.deps.reporter
      .saveAgentRun?.(rec)
      .catch((err: unknown) =>
        this.log(
          `Could not persist agent run: ${err instanceof Error ? err.message : String(err)}`,
          'warn',
          'engine',
        ),
      );
  }

  private async saveIntel(): Promise<void> {
    if (!this.intel || !this.deps.reporter.saveIntel) return;
    await this.deps.reporter
      .saveIntel(this.intel)
      .catch((err: unknown) =>
        this.log(
          `Could not persist repository analysis: ${err instanceof Error ? err.message : String(err)}`,
          'warn',
          'engine',
        ),
      );
  }

  private strategyIntel(folder: string): StrategyIntel | undefined {
    const intel = this.intel;
    if (!intel) return undefined;
    const graph = this.graph;
    const full = (p: string) => prefixPath(folder, p);
    const rel = (p: string) =>
      folder && p.startsWith(folder + '/') ? p.slice(folder.length + 1) : folder ? null : p;
    return {
      summary: repositorySummary(intel),
      neighbours: (p) => {
        if (!graph) return [];
        const f = full(p);
        const out: { path: string; relation: string }[] = [];
        for (const t of graph.edges.get(f) ?? []) {
          const r = rel(t);
          if (r) out.push({ path: r, relation: `imported by ${p}` });
        }
        for (const t of graph.reverse.get(f) ?? []) {
          const r = rel(t);
          if (r) out.push({ path: r, relation: `imports ${p}` });
        }
        return out.slice(0, 15);
      },
      findingsFor: (p) =>
        intel.findings
          .filter((x) => x.file === full(p) && x.status === 'open')
          .slice(0, 5)
          .map((x) => `${x.severity} ${x.rule} line ${x.line ?? '?'}: ${x.title}`),
    };
  }

  private log(
    message: string,
    level: 'info' | 'warn' | 'error' | 'success' | 'debug' = 'info',
    source = 'engine',
  ) {
    this.deps.sink.emit({
      type: 'log',
      level,
      message: this.folder ? `[${this.folder}] ${message}` : message,
      source,
    });
  }

  private async setStatus(status: JobStatus, message: string, extra: JobUpdate = {}) {
    this.sm.transition(status);
    const health = healthForStatus(status);
    this.deps.sink.emit({ type: 'status', status, health, message });
    await this.deps.reporter.update({ status, health, ...extra });
  }

  private async stage(stage: StageName, message: string) {
    this.deps.sink.emit({ type: 'stage', stage, message });
    await this.deps.reporter.update({ currentStage: stage });
  }

  private async beat(value: number, message: string) {
    this.heartbeat = value;
    this.deps.sink.emit({ type: 'heartbeat', value, message });
    await this.deps.reporter.update({ heartbeat: value });
  }

  private async checkCancelled() {
    if (this.deps.isCancelled && (await this.deps.isCancelled())) {
      throw new ResurrectionError('CANCELLED', 'The resurrection was cancelled.');
    }
  }

  private timeLeft(): number {
    return this.config.jobTimeoutMs - (this.clock.now() - this.startedAt);
  }

  private async recordAttempt(a: Omit<AttemptRecord, 'seq'>): Promise<AttemptRecord> {
    const attempt: AttemptRecord = {
      ...a,
      seq: this.attempts.length + 1,
      ...(this.folder ? { project: this.folder, files: a.files.map((f) => prefixPath(this.folder, f)) } : {}),
    };
    this.attempts.push(attempt);
    await this.deps.reporter.saveAttempt(attempt);
    this.deps.sink.emit({ type: 'attempt', attempt, message: `${attempt.status}: ${attempt.title}` });
    return attempt;
  }

  // ------------------------------------------------------------------ stages

  private async clone(input: PipelineInput, repoDir: string): Promise<{ sha: string; date: string | null }> {
    if (input.preCloned) return { sha: input.preCloned.commitSha, date: input.preCloned.commitDate };
    await this.deps.sandbox.ensureImage(CLONE_IMAGE, (l) => this.log(l, 'debug', 'docker'));
    const script =
      'git -c init.defaultBranch=main clone --depth 1 --single-branch --no-tags --quiet -- "$1" . ' +
      '&& git -c safe.directory="*" log -1 --format=%H%n%cI';
    for (let attempt = 1; attempt <= 2; attempt++) {
      this.log(`$ git clone --depth 1 ${input.repo.url}`, 'info', 'clone');
      const res = await this.deps.sandbox.run(
        {
          image: CLONE_IMAGE,
          command: ['sh', '-c', script, 'clone', input.repo.url],
          workdir: repoDir,
          network: 'bridge',
          timeoutMs: this.config.cloneTimeoutMs,
          env: { GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' },
          label: 'clone',
        },
        (l) => this.log(l, 'debug', 'clone'),
      );
      if (res.exitCode === 0 && !res.timedOut) {
        const lines = res.output.trim().split(/\r?\n/);
        const date = lines.pop()?.trim() ?? '';
        const sha = lines.pop()?.trim() ?? '';
        if (/^[0-9a-f]{40}$/.test(sha)) return { sha, date: Number.isNaN(Date.parse(date)) ? null : date };
        throw new ResurrectionError('CLONE_FAILED', 'Cloned the repository but could not read the commit.');
      }
      if (
        /Repository not found|could not read Username|Authentication failed|terminal prompts disabled/i.test(
          res.output,
        )
      ) {
        throw new ResurrectionError(
          'REPO_NOT_FOUND_OR_PRIVATE',
          'Repository not found or private. Private repositories are not supported yet.',
        );
      }
      const network =
        res.timedOut ||
        /Could not resolve host|Connection (?:timed out|reset|refused)|early EOF|RPC failed/i.test(
          res.output,
        );
      if (!network)
        throw new ResurrectionError(
          'CLONE_FAILED',
          `git clone failed: ${res.output.split(/\r?\n/).slice(-3).join(' ')}`,
        );
      if (attempt === 2)
        throw new ResurrectionError('NETWORK_ERROR', 'Network error while cloning the repository.');
      this.log('Network error while cloning; retrying once.', 'warn', 'clone');
      await this.deps.sandbox.run({
        image: CLONE_IMAGE,
        command: ['sh', '-c', 'rm -rf ./* ./.[!.]* 2>/dev/null; true'],
        workdir: repoDir,
        network: 'none',
        timeoutMs: 60_000,
        label: 'clean',
      });
    }
    throw new ResurrectionError('CLONE_FAILED', 'git clone failed.');
  }

  private strategiesFor(eco: Ecosystem): FixStrategy[] {
    const all = [...eco.strategies];
    if (this.deps.llm) all.push(llmSourceFix);
    return all.sort((a, b) => a.invasiveness - b.invasiveness);
  }

  private async repairLoop(
    ws: Workspace,
    eco: Ecosystem,
    verifier: Verifier,
    baseline: VerificationResult,
    commitDate: string | null,
    cacheDir: string,
    pm: string,
  ): Promise<VerificationResult> {
    let state = baseline;
    const tried = new Set<string>();
    const strategies = this.strategiesFor(eco);
    const suggested = new Set<string>();
    const explained = new Set<string>();
    let runtimeAttempts = 0;

    while (runtimeAttempts < this.config.maxAttempts) {
      await this.checkCancelled();
      if (this.timeLeft() < this.config.timeouts.install) {
        this.log('Time budget nearly exhausted; stopping repairs.', 'warn');
        break;
      }
      const runtime = await verifier.runtime();
      const ctx: StrategyContext = {
        ws,
        runtime,
        commitDate,
        registry: this.deps.registries?.[eco.id] ?? this.deps.registry,
        upstream: this.deps.upstream ?? null,
        llm: this.deps.llm,
        ecosystem: { id: eco.id, packageManager: pm },
        attempts: this.attempts
          .filter((a) => (a.project ?? '') === this.folder)
          .map((a) => ({
            title: a.title,
            status: a.status,
            reason: a.reason,
            fingerprint: a.fingerprint,
            strategyId: a.strategyId,
            detail: this.attemptDetail.get(a.seq),
          })),
        llmMaxPerIssue: this.config.llmMaxPerIssue,
        current: state,
        log: (m) => this.log(m, 'info', 'repair'),
        intel: this.strategyIntel(this.folder),
        agent: (r) => void this.agent(r),
        sandbox: {
          regenerateFiles: (edits) => this.regenerateFiles(ws, eco, edits, runtime, cacheDir),
          regenerateLockfile: async (edits) => {
            const files = await this.regenerateFiles(ws, eco, edits, runtime, cacheDir);
            const lock = (await eco.lockfileRegeneration(ws))?.lockfile;
            return files.find((f) => f.path === lock) ?? null;
          },
        },
      };

      let pick: { issue: Issue; proposal: FixProposal } | null = null;
      outer: for (const issue of sortIssues(state.issues)) {
        if (SUGGESTION_ONLY.has(issue.kind)) {
          if (!suggested.has(issue.fingerprint)) {
            suggested.add(issue.fingerprint);
            await this.suggest(issue);
          }
          continue;
        }
        const handlers = strategies.filter((s) => s.handles.includes(issue.kind));
        const considered: string[] = [];
        if (handlers.length === 0 && !explained.has(issue.fingerprint)) {
          explained.add(issue.fingerprint);
          this.log(`No automatic strategy handles "${issue.kind}" (${issue.title}).`, 'warn', 'repair');
        }
        for (const strategy of handlers) {
          let proposals: FixProposal[] = [];
          try {
            proposals = await strategy.propose(issue, ctx);
          } catch (err) {
            // A cancel, job timeout or lost Docker daemon stops the job; it is not a strategy failure.
            if (err instanceof ResurrectionError && JOB_FATAL_CODES.has(err.code)) throw err;
            this.log(
              `Strategy ${strategy.id} failed: ${err instanceof Error ? err.message : String(err)}`,
              'warn',
              'repair',
            );
            const key = `${issue.fingerprint}::${strategy.id}::error`;
            considered.push(`${strategy.id}: error`);
            if (!tried.has(key)) {
              tried.add(key);
              await this.recordAttempt({
                issueKind: issue.kind,
                fingerprint: issue.fingerprint,
                strategyId: strategy.id,
                title: `${strategy.id} could not produce a fix`,
                rationale: ISSUE_EXPLANATIONS[issue.kind].cause,
                status: 'ERROR',
                reason: err instanceof Error ? err.message : String(err),
                files: [],
                durationMs: 0,
              });
            }
            continue;
          }
          const fresh = proposals.filter(
            (p) =>
              p.edits.length > 0 &&
              !tried.has(`${issue.fingerprint}::${strategy.id}::${p.title}`) &&
              !tried.has(`${issue.fingerprint}::edits::${editsKey(p.edits)}`),
          );
          considered.push(
            `${strategy.id}: ${fresh.length ? `${fresh.length} candidate(s)` : 'nothing to try'}`,
          );
          const proposal = fresh[0];
          if (proposal) {
            tried.add(`${issue.fingerprint}::${strategy.id}::${proposal.title}`);
            tried.add(`${issue.fingerprint}::edits::${editsKey(proposal.edits)}`);
            this.log(`Investigating: ${issue.title}. Consulted ${considered.join('; ')}.`, 'info', 'repair');
            pick = { issue, proposal };
            break outer;
          }
        }
        if (handlers.length > 0 && !explained.has(issue.fingerprint)) {
          explained.add(issue.fingerprint);
          this.log(
            `No safe fix found for "${issue.title}". Consulted ${considered.join('; ')}.`,
            'warn',
            'repair',
          );
        }
      }
      if (!pick) break;

      runtimeAttempts++;
      state = await this.tryFix(ws, verifier, state, pick.issue, pick.proposal);
      await this.beat(state.score, `Heartbeat ${state.score}`);
    }

    // Anything left with no automatic fix becomes a suggestion so the user knows what to do next.
    for (const issue of state.issues) {
      if (
        !suggested.has(issue.fingerprint) &&
        !this.attempts.some(
          (a) =>
            a.fingerprint === issue.fingerprint &&
            (a.project ?? '') === this.folder &&
            (a.status === 'VERIFIED' || a.status === 'VERIFIED_STATIC'),
        )
      ) {
        suggested.add(issue.fingerprint);
        await this.suggest(issue);
      }
    }
    return state;
  }

  private async suggest(issue: Issue) {
    await this.recordAttempt({
      issueKind: issue.kind,
      fingerprint: issue.fingerprint,
      strategyId: 'manual',
      title: `Manual follow-up: ${issue.title}`,
      rationale: `${ISSUE_EXPLANATIONS[issue.kind].cause} ${ISSUE_EXPLANATIONS[issue.kind].advice}`,
      status: 'SUGGESTED',
      reason: 'Not applied: no automatic fix could be verified for this issue.',
      files: [],
      durationMs: 0,
    });
  }

  private async tryFix(
    ws: Workspace,
    verifier: Verifier,
    prev: VerificationResult,
    issue: Issue,
    proposal: FixProposal,
  ): Promise<VerificationResult> {
    const started = this.clock.now();
    if (this.sm.status === 'VERIFYING') await this.setStatus('REPAIRING', 'Applying the next fix');
    this.log(`Trying fix: ${proposal.title}`, 'info', 'repair');
    const beforeContents = await Promise.all(
      proposal.edits.map(async (e) => ({ path: e.path, before: await ws.current(e.path) })),
    );
    // Refuse proposals the patch could not express (binary content, unquotable paths) before touching
    // the workspace, so a kept fix can always be downloaded and applied with `git apply`.
    const refusal = beforeContents
      .map((b, i) =>
        patchRefusal({
          path: prefixPath(this.folder, b.path),
          before: b.before,
          after: proposal.edits[i]!.content,
        }),
      )
      .find((r) => r !== null);
    if (refusal) {
      this.log(`Not trying "${proposal.title}": ${refusal}.`, 'warn', 'repair');
      return prev;
    }
    const snapshot = await ws.applyEdits(proposal.edits);
    const diff = createGitPatch(
      beforeContents.map((b, i) => ({
        path: prefixPath(this.folder, b.path),
        before: b.before,
        after: proposal.edits[i]!.content,
      })),
    );
    this.log(
      `Candidate patch applied in the sandbox workspace: ${proposal.edits.map((e) => e.path).join(', ')}`,
      'info',
      'patch',
    );
    const maxFiles = this.config.maxFilesModified ?? 50;
    const maxBytes = this.config.maxPatchBytes ?? 1024 * 1024;
    const newFiles = proposal.edits
      .map((e) => prefixPath(this.folder, e.path))
      .filter((p) => !this.keptFiles.has(p));
    const overFiles = this.keptFiles.size + newFiles.length > maxFiles;
    const overBytes = this.keptPatchBytes + diff.length > maxBytes;
    if (overFiles || overBytes) {
      await ws.rollback(snapshot);
      const limit = overFiles
        ? `Files-modified budget of ${maxFiles} reached (MAX_FILES_MODIFIED).`
        : `Patch size budget of ${maxBytes} bytes reached (MAX_PATCH_BYTES).`;
      this.limitsReached.add(limit);
      this.log(`Not verifying "${proposal.title}": ${limit} Candidate rolled back.`, 'warn', 'repair');
      return prev;
    }
    await this.setStatus('VERIFYING', `Verifying: ${proposal.title}`);
    this.log('Re-running install, build, and test with the candidate applied.', 'info', 'verify');

    let next: Awaited<ReturnType<Verifier['verify']>>;
    try {
      next = await verifier.verify();
    } catch (err) {
      // Never leave an unverified candidate in the workspace (and therefore in the patch).
      await ws.rollback(snapshot);
      this.log(`Verification aborted; candidate rolled back: ${proposal.title}`, 'warn', 'verify');
      throw err;
    }
    const decision = decideAcceptance(prev, next, issue.fingerprint);
    await this.agent({
      role: 'verifier',
      kind: 'sandbox',
      status: decision.accept ? 'completed' : 'rejected',
      summary: `${decision.accept ? 'Accepted' : 'Rejected'} "${proposal.title}": ${decision.reason} (install ${next.steps.install.status}, build ${next.steps.build.status}, test ${next.steps.test.status})`,
      durationMs: this.clock.now() - started,
      fingerprint: issue.fingerprint,
    });
    const base = {
      issueKind: issue.kind,
      fingerprint: issue.fingerprint,
      strategyId: proposal.strategyId,
      title: proposal.title,
      rationale: proposal.rationale,
      files: proposal.edits.map((e) => e.path),
      diff,
      verification: { runtime: next.runtime, score: next.score, steps: summarizeSteps(next.steps) },
      durationMs: this.clock.now() - started,
      reason: decision.reason,
    };
    if (decision.accept) {
      // A fix that was only checked statically (nothing was executed) must never read as runtime-verified.
      const staticOnly = proposal.kind === 'static';
      const reason = staticOnly
        ? `Statically verified: the targeted issue is gone and nothing that passed before regressed. The project was not executed. ${decision.reason}`
        : decision.reason;
      this.log(`Fix verified and kept: ${proposal.title}. ${reason}`, 'success', 'repair');
      for (const p of newFiles) this.keptFiles.add(p);
      this.keptPatchBytes += diff.length;
      await this.recordAttempt({ ...base, reason, status: staticOnly ? 'VERIFIED_STATIC' : 'VERIFIED' });
      return next;
    }
    await ws.rollback(snapshot);
    this.log(`Fix reverted: ${proposal.title}. ${decision.reason}`, 'warn', 'repair');
    const failing = STEP_NAMES.find(
      (s) => next.steps[s].status === 'failed' || next.steps[s].status === 'timeout',
    );
    const reverted = await this.recordAttempt({ ...base, status: 'REVERTED' });
    this.attemptDetail.set(
      reverted.seq,
      failing
        ? `After this change ${failing} ${next.steps[failing].status}:\n${next.steps[failing].logTail.slice(-1500)}`
        : decision.reason,
    );
    return prev;
  }

  /**
   * Run the ecosystem's lockfile command with `edits` applied, return every regenerated file that changed
   * (the lockfile and any `extraFiles`), then restore the workspace. The caller decides what to keep.
   */
  private async regenerateFiles(
    ws: Workspace,
    eco: Ecosystem,
    edits: FileEdit[],
    runtimeSel: RuntimeSelection,
    cacheDir: string,
  ): Promise<FileEdit[]> {
    const regen = await eco.lockfileRegeneration(ws);
    if (!regen) return [];
    const paths = [regen.lockfile, ...(regen.extraFiles ?? [])];
    const before = new Map<string, string | null>();
    for (const p of paths) before.set(p, await ws.current(p));
    // Track the files in the snapshot so rollback restores them even if they were untouched so far.
    const snapshot = await ws.applyEdits([
      ...edits,
      ...paths.map((p) => ({ path: p, content: before.get(p) ?? null })),
    ]);
    try {
      this.log(`$ ${regen.command.join(' ')}`, 'info', 'lockfile');
      const res = await this.deps.sandbox.run(
        {
          image: runtimeSel.image,
          command: regen.command,
          workdir: ws.root,
          cacheDir,
          network: 'bridge',
          timeoutMs: this.config.timeouts.install,
          env: { ...SANDBOX_ENV, ...eco.sandboxEnv(runtimeSel) },
          label: 'lockfile',
        },
        (l) => this.log(l, 'debug', 'lockfile'),
      );
      if (res.exitCode !== 0 || res.timedOut) {
        this.log('Lockfile regeneration failed; skipping this proposal.', 'warn', 'lockfile');
        return [];
      }
      const out: FileEdit[] = [];
      for (const p of paths) {
        const content = await ws.read(p);
        if (content !== null && content !== before.get(p)) out.push({ path: p, content });
      }
      return out;
    } finally {
      await ws.rollback(snapshot);
    }
  }
  // ------------------------------------------------------------------ intelligence

  private async analyzeRepository(ws: Workspace, ecosystems: string[]): Promise<void> {
    const deep = this.config.deepAnalysis ?? true;
    const limits = { ...DEFAULT_ANALYSIS_LIMITS, ...this.config.analysis };
    if (deep && this.deps.vulnerabilities)
      this.vulnLookup = new VulnerabilityLookup(this.deps.vulnerabilities);
    const started = this.clock.now();
    this.log(
      deep
        ? 'Building the repository inventory and architecture map (read-only, nothing is executed).'
        : 'Deep analysis is off: building the file inventory only.',
      'info',
      'analyze',
    );
    try {
      const res = await analyzeRepository(ws, {
        deep,
        ...limits,
        timeBudgetMs: Math.min(limits.timeBudgetMs, Math.max(10_000, this.timeLeft() / 4)),
        now: () => this.clock.now(),
        executable: EXECUTABLE_PACKAGE_MANAGERS,
        vulns: this.vulnLookup,
        vulnDbDisabled: this.config.vulnDbDisabled,
      });
      this.intel = res.intel;
      this.graph = res.graph;
      const s = res.intel.summary;
      const c = res.intel.coverage;
      await this.agent({
        role: 'intelligence',
        kind: 'deterministic',
        status: 'completed',
        summary:
          `Inventoried ${res.inventory.totals.files} files in ${res.inventory.totals.directories} folders; ` +
          `languages ${
            s.languages
              .slice(0, 5)
              .map((l) => `${l.language} ${l.files}`)
              .join(', ') || 'none'
          }; ` +
          `${s.packages} package(s)${s.monorepoTools.length ? ` (${s.monorepoTools.map((m) => m.name).join(', ')})` : ''}; ` +
          (res.graph
            ? `${res.graph.architecture.parsedFiles} files parsed, ${s.architecture.edges} internal imports, ${s.architecture.cycles} cycle(s), ${s.architecture.routes} route(s), ${s.architecture.models} model(s).`
            : 'architecture map skipped.'),
        durationMs: this.clock.now() - started,
      });
      for (const r of res.inventory.excluded)
        this.log(
          `Excluded ${r.count} path(s): ${r.reason} (e.g. ${r.examples.slice(0, 3).join(', ')})`,
          'debug',
          'analyze',
        );
      if (res.inventory.truncated)
        this.log(`Inventory incomplete: ${res.inventory.truncated.reason}`, 'warn', 'analyze');
      for (const n of c.notExecuted)
        this.log(`Detected but not executed (no install/build/test adapter): ${n}`, 'warn', 'analyze');
      this.log(
        `Coverage: ${c.sourceFilesAnalyzed}/${c.sourceFiles} source files analysed (${c.percent}%). Vulnerability check: ${c.vulnerabilityCheck}.`,
        c.percent < 100 ? 'warn' : 'info',
        'analyze',
      );
      const sev = s.severity;
      await this.agent({
        role: 'bug-hunter',
        kind: 'deterministic',
        status: 'completed',
        summary: `${res.intel.findings.length} finding(s): ${sev.critical} critical, ${sev.high} high, ${sev.medium} medium, ${sev.low} low, ${sev.info} info. Ecosystems to verify: ${ecosystems.join(', ')}.`,
        durationMs: c.durationMs,
      });
      for (const f of res.intel.findings
        .filter((x) => x.severity === 'critical' || x.severity === 'high')
        .slice(0, 25))
        this.log(`Finding [${f.severity}/${f.confidence}]: ${f.title}`, 'warn', 'analyze');
      this.deps.sink.emit({ type: 'intel', summary: s, message: 'Repository analysis complete' });
      await this.saveIntel();
    } catch (err) {
      // Analysis is advisory: a failure here must not stop the resurrection, but it is never hidden.
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`Repository analysis failed: ${msg}`, 'error', 'analyze');
      await this.agent({
        role: 'intelligence',
        kind: 'deterministic',
        status: 'failed',
        summary: msg,
        durationMs: this.clock.now() - started,
      });
    }
  }

  /**
   * File-based issues re-checked on every verification of one project: vulnerable dependencies (OSV) and
   * static findings of repair class A/B. Static-only ecosystems are excluded (their health counts issues).
   */
  private extraIssuesFor(
    run: { ws: Workspace; folder: string; eco: Ecosystem },
    allFolders: string[],
  ): (() => Promise<Issue[]>) | undefined {
    const lookup = this.vulnLookup;
    const eco = OSV_ECOSYSTEM[run.eco.id];
    let tracker: FindingTracker | null = null;
    if (this.intel && this.graph && run.eco.verification !== 'static') {
      tracker = new FindingTracker(
        this.intel.findings,
        run.folder,
        allFolders.filter((f) => f !== run.folder),
        this.graph.byLowerPath,
      );
      const map = tracker.mapping();
      for (const f of this.intel.findings) {
        const fp = map.get(f.fingerprint);
        if (fp) f.issueFingerprint = fp;
      }
      if (tracker.size === 0) tracker = null;
    }
    if ((!lookup || !eco) && !tracker) return undefined;
    return async () => [
      ...(lookup && eco ? await lookup.issuesFor(run.ws, run.folder, eco) : []),
      ...(tracker ? await tracker.issues(run.ws) : []),
    ];
  }

  /**
   * Class-A configuration fix: append variables read in code to the committed example env file, with empty
   * values. Verified statically by re-reading the example file; nothing is executed.
   */
  private async staticEnvDocFix(ws: Workspace): Promise<void> {
    const f = this.intel?.findings.find(
      (x) => x.rule === 'configuration/undocumented-env' && x.repairClass === 'A',
    );
    if (!f?.file) return;
    const keys = [...f.evidence.matchAll(/([A-Z_][A-Z0-9_]*) \(/g)].map((m) => m[1]!);
    const before = await ws.current(f.file).catch(() => null);
    if (before === null || keys.length === 0) return;
    const missing = keys.filter((k) => !envExampleKeys(before).has(k));
    if (missing.length === 0) return;
    const fingerprint = 'finding:configuration/undocumented-env';
    f.issueFingerprint = fingerprint;
    const after = `${before.replace(/\s*$/, '\n')}\n# Read in code but previously undocumented (added by RepoRevive). Fill in real values locally; never commit secrets.\n${missing.map((k) => `${k}=`).join('\n')}\n`;
    const started = this.clock.now();
    const snapshot = await ws.applyEdits([{ path: f.file, content: after }]);
    const documented = envExampleKeys((await ws.current(f.file)) ?? '');
    const ok = missing.every((k) => documented.has(k));
    if (!ok) await ws.rollback(snapshot);
    await this.recordAttempt({
      issueKind: 'undocumented-env',
      fingerprint,
      strategyId: 'env-example-document',
      title: `Document ${missing.length} environment variable(s) in ${f.file}`,
      rationale: `${ISSUE_EXPLANATIONS['undocumented-env'].cause} Added with empty values: ${missing.join(', ')}.`,
      status: ok ? 'VERIFIED_STATIC' : 'REVERTED',
      reason: ok
        ? 'Statically verified: every variable is now listed in the example file. No value was added; nothing was executed.'
        : 'The updated example file did not list the variables, so the change was reverted.',
      files: [f.file],
      diff: createGitPatch([{ path: f.file, before, after: ok ? after : before }]),
      durationMs: this.clock.now() - started,
    });
  }
  private async planRepairs(
    runs: { folder: string; eco: Ecosystem; baseline: VerificationResult | null }[],
  ): Promise<void> {
    const started = this.clock.now();
    const issues = runs.flatMap((r) =>
      (r.baseline?.issues ?? []).map((issue) => ({
        project: r.folder,
        issue,
        automatable:
          !SUGGESTION_ONLY.has(issue.kind) &&
          this.strategiesFor(r.eco).some((s) => s.handles.includes(issue.kind)),
      })),
    );
    const plan = buildRepairPlan({ issues, findings: this.intel?.findings ?? [] });
    if (this.intel) this.intel.plan = plan;
    await this.agent({
      role: 'planner',
      kind: 'deterministic',
      status: 'completed',
      summary: `Repair plan: ${plan.items.length} item(s): ${plan.summary.autoRepair} automatic, ${plan.summary.humanReview} need human review, ${plan.summary.informational} informational.${plan.items.some((i) => i.conflictsWith.length) ? ' Items editing the same file are applied one at a time and re-verified.' : ''}`,
      durationMs: this.clock.now() - started,
    });
    for (const i of plan.items.slice(0, 15))
      this.log(`Plan ${i.id} [${i.action}, risk ${i.risk}]: ${i.title}`, 'info', 'diagnose');
    await this.saveIntel();
  }

  private async finalizeIntel(changes: FileChange[]): Promise<void> {
    if (!this.intel) return;
    const finalContent = new Map(changes.map((c) => [c.path, c.after]));
    this.intel.findings = finalFindingStatus(
      this.intel.findings,
      this.attempts,
      finalContent,
      new Date(this.clock.now()),
    );
    if (this.intel.plan) applyAttempts(this.intel.plan.items, this.attempts);
    if (this.intel.plan)
      for (const i of this.intel.plan.items)
        if (
          i.status === 'planned' &&
          this.intel.findings.some((f) => i.fingerprints.includes(f.fingerprint) && f.status === 'fixed')
        )
          i.status = 'repaired';
    await this.saveIntel();
  }

  private async staticCiFixes(ws: Workspace, workflows: string[], targetMajor: number): Promise<Issue[]> {
    const issues: Issue[] = [];
    for (const wf of workflows) {
      const text = await ws.current(wf).catch(() => null);
      if (text === null) continue;
      const res = analyzeWorkflow(text, targetMajor);
      if (!res.findings.length) continue;
      const issue: Issue = {
        kind: 'outdated-ci',
        fingerprint: `outdated-ci:${wf}`,
        step: 'static',
        severity: 'warning',
        title: `Outdated GitHub Actions configuration in ${wf}`,
        evidence: res.findings.map((f) => `line ${f.line}: ${f.message}`).join('\n'),
        data: { path: wf },
      };
      issues.push(issue);
      this.deps.sink.emit({ type: 'issue', issue, message: issue.title });

      const started = this.clock.now();
      const diff = createGitPatch([{ path: wf, before: text, after: res.text }]);
      const snapshot = await ws.applyEdits([{ path: wf, content: res.text }]);
      const ok = isValidYaml(res.text) && analyzeWorkflow(res.text, targetMajor).findings.length === 0;
      if (!ok) await ws.rollback(snapshot);
      await this.recordAttempt({
        issueKind: 'outdated-ci',
        fingerprint: issue.fingerprint,
        strategyId: 'ci-modernize',
        title: `Modernize ${wf}`,
        rationale: `${ISSUE_EXPLANATIONS['outdated-ci'].cause} Changes: ${[...new Set(res.findings.map((f) => f.message))].join(' ')}`,
        status: ok ? 'VERIFIED_STATIC' : 'REVERTED',
        reason: ok
          ? 'Statically verified: the workflow is valid YAML and no outdated rules remain. GitHub Actions itself was not run.'
          : 'The rewritten workflow did not validate, so it was reverted.',
        files: [wf],
        diff,
        durationMs: this.clock.now() - started,
      });
    }
    return issues;
  }

  // ------------------------------------------------------------------ main

  async run(input: PipelineInput): Promise<PipelineOutcome> {
    const repoDir = path.join(input.jobDir, 'repo');
    const cacheDir = path.join(input.jobDir, 'cache');
    let ws: Workspace | null = null;
    let runs: ProjectRun[] = [];
    let notRunProjects: { folder: string; ecosystem: string; reason: string }[] = [];
    let staticIssues: Issue[] = [];
    let commit: { sha: string; date: string | null } | null = null;
    let warnings: string[] = [];
    let error: ResurrectionError | null = null;

    /**
     * Run `fn` for every project that is still active. With several projects an error ends only that
     * project (the others continue); job-fatal errors and single-project jobs rethrow as before.
     */
    const phase = async (fn: (run: ProjectRun) => Promise<void>): Promise<void> => {
      const isolate = runs.length > 1;
      for (const run of runs) {
        if (run.notRun || run.error) continue;
        this.folder = run.folder;
        try {
          await this.checkCancelled();
          await fn(run);
        } catch (err) {
          const e = toResurrectionError(err);
          if (!isolate || JOB_FATAL_CODES.has(e.code)) throw err;
          run.error = e;
          this.log(`${e.code}: ${e.message}. Continuing with the other projects.`, 'error', 'engine');
        } finally {
          this.folder = '';
        }
      }
    };

    try {
      await fs.mkdir(repoDir, { recursive: true });
      await fs.mkdir(cacheDir, { recursive: true });

      // A cancel can arrive between the worker's claim and the start: stop before any network or sandbox work.
      await this.checkCancelled();
      await this.setStatus('CLONING', `Exhuming ${input.repo.owner}/${input.repo.name}`);
      await this.stage('clone', 'Cloning repository into an isolated sandbox');
      commit = await this.clone(input, repoDir);
      this.log(
        `Cloned commit ${commit.sha.slice(0, 12)}${commit.date ? ` from ${commit.date.slice(0, 10)}` : ''}`,
        'success',
        'clone',
      );
      await this.deps.reporter.update({
        commitSha: commit.sha,
        commitDate: commit.date ? new Date(commit.date) : undefined,
      });
      const commitDate = commit.date;

      await this.checkCancelled();
      await this.setStatus('ANALYZING', 'Examining the remains');
      await this.stage('analyze', 'Inspecting manifest, lockfiles, scripts, and workflows');
      ws = await Workspace.open(repoDir);
      const registered = this.deps.ecosystems ?? ECOSYSTEMS;
      const discovery = await discoverProjects(ws, registered, { maxProjects: this.config.maxProjects });
      if (discovery.projects.length === 0)
        throw new ResurrectionError(
          'NO_SUPPORTED_PROJECT',
          `No supported project found at the repository root or in its sub-folders. Supported: ${registered.map((e) => e.displayName).join(', ')}.`,
        );
      notRunProjects = discovery.notRun;
      runs = discovery.projects.map((p) => ({
        folder: p.folder,
        ws: p.ws,
        eco: p.ecosystem,
        detection: detectionSummary(p.ecosystem.id, p.detection),
        analysis: null,
        verifier: null,
        baseline: null,
        state: null,
        final: null,
        error: null,
      }));
      for (const w of discovery.warnings) {
        warnings.push(w);
        this.log(w, 'warn', 'analyze');
      }
      for (const n of notRunProjects) {
        const msg = `${n.folder || '(root)'}: ${n.reason}`;
        warnings.push(msg);
        this.log(msg, 'warn', 'analyze');
      }
      for (const p of discovery.projects) {
        if (!p.detection.ambiguous) continue;
        const names = p.detection.candidates
          .map(
            (c) =>
              `${c.ecosystem.displayName} (${c.detection.confidence.toFixed(2)}: ${c.detection.evidence.join(', ')})`,
          )
          .join('; ');
        const msg = `${p.folder ? `[${p.folder}] ` : ''}Ambiguous ecosystem detection; using ${p.ecosystem.displayName}. Candidates: ${names}.`;
        warnings.push(msg);
        this.log(msg, 'warn', 'analyze');
      }

      await this.analyzeRepository(
        ws,
        discovery.projects.map((p) => p.ecosystem.displayName),
      );

      await phase(async (run) => {
        const analysis = await run.eco.analyze(run.ws);
        run.analysis = analysis;
        warnings.push(...analysis.warnings.map((w) => (run.folder ? `[${run.folder}] ${w}` : w)));
        if (run === runs[0]) {
          await this.deps.reporter.update({
            analysis,
            ecosystem: run.eco.id,
            packageManager: analysis.packageManager,
          });
        }
        this.log(
          `${run.eco.displayName} project${analysis.projectName ? ` "${analysis.projectName}"` : ''}: ${analysis.dependencies.length} dependencies, ` +
            `lockfile: ${analysis.lockfiles.join(', ') || 'none'}, build: ${analysis.hasBuild ? 'yes' : 'no'}, tests: ${analysis.hasTests ? (analysis.testFramework ?? 'yes') : 'none'}`,
          'info',
          'analyze',
        );
        for (const w of analysis.warnings) this.log(w, 'warn', 'analyze');
        run.verifier = new Verifier(
          run.ws,
          run.eco,
          this.deps.sandbox,
          new ProjectSink(this.deps.sink, run.folder),
          {
            timeouts: this.config.timeouts,
            networkForBuild: this.config.networkForBuild,
            cacheDir,
            env: SANDBOX_ENV,
            extraIssues: this.extraIssuesFor(
              run,
              runs.map((r) => r.folder),
            ),
          },
        );
      });

      await this.checkCancelled();
      await this.setStatus('BASELINE', 'Recording baseline failures');
      await this.stage('baseline', 'Running install, build, and test on the untouched code');
      await phase(async (run) => {
        if (run !== runs[0] && this.timeLeft() < this.config.timeouts.install) {
          run.notRun = 'Not run: the job time budget was exhausted.';
          this.log(run.notRun, 'warn', 'baseline');
          return;
        }
        const verifier = run.verifier!;
        const runtime = await verifier.runtime();
        this.log(`Selected ${runtime.label} (from ${runtime.source})`, 'info', 'baseline');
        run.baseline = await verifier.verify({ clean: true });
        run.state = run.baseline;
        run.baselineChecks = await verifier.runChecks(run.baseline);
        if (run === runs[0]) {
          await this.deps.reporter.update({
            baseline: summarizeVerification(run.baseline),
            runtime: run.baseline.runtime,
          });
        }
      });
      const baselineScore = meanScore(runs.map((r) => r.baseline?.score));
      await this.beat(baselineScore, `Baseline heartbeat ${baselineScore}`);

      await this.setStatus('DIAGNOSING', 'Diagnosing cause of death');
      await this.stage('diagnose', 'Classifying failures');
      await phase(async (run) => {
        const baseline = run.baseline;
        if (!baseline) return;
        for (const issue of baseline.issues) {
          this.deps.sink.emit({
            type: 'issue',
            issue: run.folder ? { ...issue, title: `[${run.folder}] ${issue.title}` } : issue,
            message: run.folder ? `[${run.folder}] ${issue.title}` : issue.title,
          });
          this.log(`Found: ${issue.title}`, issue.severity === 'warning' ? 'warn' : 'error', 'diagnose');
          const d = issue.diagnostic;
          if (d) {
            const parts = [
              `category=${d.category}`,
              d.file && `file=${d.file}`,
              d.lifecycle && `lifecycle=${d.lifecycle}`,
              d.command && `command=${d.command}`,
              d.httpStatus && `http=${d.httpStatus}`,
              d.resources?.length && `resources=${d.resources.join(',')}`,
            ].filter(Boolean);
            this.log(`  ${parts.join(' ')}`, 'info', 'diagnose');
          }
        }
        if (baseline.issues.length === 0) this.log('No runtime failures found.', 'success', 'diagnose');
      });
      await this.planRepairs(runs);
      const autoRepair = this.config.autoRepair ?? true;
      if (!autoRepair)
        this.log(
          'Automatic repair is turned off for this job: analysis and baseline only, nothing is changed.',
          'warn',
          'repair',
        );

      if (autoRepair && runs.some((r) => !r.notRun && !r.error && (r.baseline?.issues.length ?? 0) > 0)) {
        await this.setStatus('REPAIRING', 'Attempting resurrection');
        await this.stage('repair', 'Applying fixes one at a time, verifying each');
        await phase(async (run) => {
          if (!run.baseline || run.baseline.issues.length === 0) return;
          if (this.sm.status !== 'REPAIRING') await this.setStatus('REPAIRING', 'Attempting resurrection');
          run.state = await this.repairLoop(
            run.ws,
            run.eco,
            run.verifier!,
            run.baseline,
            commitDate,
            cacheDir,
            run.analysis!.packageManager,
          );
          const mine = this.attempts.filter((a) => (a.project ?? '') === run.folder);
          const count = (s: string) => mine.filter((a) => a.status === s).length;
          this.log(
            `Repair stage finished: ${count('VERIFIED')} verified, ${count('REVERTED')} reverted, ${count('ERROR')} errored, ${count('SUGGESTED')} suggested (unverified).`,
            'info',
            'repair',
          );
        });
      }

      await this.checkCancelled();
      // GitHub Actions workflows live at the repository root and are fixed once, after the projects.
      const ciRun =
        autoRepair && runs.find((r) => r.eco.supportsCiModernize && r.verifier && !r.error && !r.notRun);
      if (ciRun) {
        const finalRuntime = await ciRun.verifier!.runtime();
        const rootRun = runs.find((r) => r.folder === '');
        const workflows = rootRun?.analysis?.workflows ?? (await listWorkflows(ws));
        staticIssues = await this.staticCiFixes(ws, workflows, finalRuntime.major);
      }
      if (autoRepair && ws) await this.staticEnvDocFix(ws);

      if (this.sm.status !== 'VERIFYING') await this.setStatus('VERIFYING', 'Final verification');
      await this.stage('finalize', 'Clean reinstall and final verification');
      await phase(async (run) => {
        const anyChange = run.ws.changes().some((c) => !c.path.startsWith('.github/'));
        const reverify = anyChange || run.state !== run.baseline;
        run.final = reverify ? await run.verifier!.verify({ clean: true }) : run.baseline;
        if (run.final) {
          // Unchanged code: the baseline check results describe the final state too.
          run.finalChecks = reverify ? await run.verifier!.runChecks(run.final) : run.baselineChecks;
          const rv = this.config.runtimeVerification;
          if (rv?.enabled && run.eco.verification !== 'static') {
            run.probe = await run.verifier!.probeRuntime(
              run.final,
              probePaths(this.intel?.architecture, run.folder),
              rv.startupTimeoutMs,
            );
          }
        }
        if (run === runs[0] && run.final) {
          await this.deps.reporter.update({
            final: summarizeVerification(run.final),
            runtime: run.final.runtime,
          });
        }
      });
      const finalScore = meanScore(runs.map((r) => r.final?.score));
      await this.beat(finalScore, `Final heartbeat ${finalScore}`);
      for (const run of runs) {
        for (const w of run.verifier?.warnings ?? []) warnings.push(run.folder ? `[${run.folder}] ${w}` : w);
      }
      warnings = [...new Set(warnings)];
    } catch (err) {
      error = toResurrectionError(err);
      this.log(`${error.code}: ${error.message}`, 'error', 'engine');
    }
    this.folder = '';

    // ------------------------------------------------------------ report (always)
    const cancelled = error?.code === 'CANCELLED';
    const noSupportedProject = error?.code === 'NO_SUPPORTED_PROJECT';

    // One patch for the whole repository: project paths are re-based onto the repository root.
    const changes: FileChange[] = [];
    if (ws) {
      const sources: { folder: string; ws: Workspace }[] = [{ folder: '', ws }];
      for (const run of runs) if (run.folder !== '') sources.push({ folder: run.folder, ws: run.ws });
      for (const s of sources)
        for (const c of s.ws.changes()) changes.push({ ...c, path: prefixPath(s.folder, c.path) });
      changes.sort((a, b) => a.path.localeCompare(b.path));
    }
    const patch = createGitPatch(changes);
    await this.finalizeIntel(changes).catch((err: unknown) =>
      this.log(
        `Could not update finding status: ${err instanceof Error ? err.message : String(err)}`,
        'warn',
        'report',
      ),
    );

    const projectResults = runs.map((r) => {
      const ran = !r.notRun && r.baseline !== null;
      const health =
        r.eco.verification === 'static'
          ? computeStaticHealth(r.baseline, r.final)
          : computeHealth(r.baseline, r.final);
      return { run: r, ran, health };
    });
    const health: Health =
      error && !noSupportedProject
        ? 'UNRECOVERABLE'
        : aggregateHealth([
            ...projectResults.map((p) => ({ health: p.health, ran: p.ran })),
            ...notRunProjects.map(() => ({ health: 'UNRECOVERABLE' as Health, ran: false })),
          ]);

    const primary = runs.find((r) => r.baseline) ?? runs[0] ?? null;
    const reportProjects: ReportProjectInput[] | undefined =
      runs.length > 1 || notRunProjects.length > 0
        ? [
            ...projectResults.map(({ run, ran, health: h }) => ({
              folder: run.folder,
              ecosystem: run.eco.id,
              packageManager: run.analysis?.packageManager ?? null,
              analysis: run.analysis,
              baseline: run.baseline,
              final: run.final,
              health: h,
              notRun: run.notRun ?? (ran ? undefined : 'Not run.'),
              error: run.error ? { code: run.error.code, message: run.error.message } : undefined,
            })),
            ...notRunProjects.map((n) => ({
              folder: n.folder,
              ecosystem: n.ecosystem,
              packageManager: null,
              analysis: null,
              baseline: null,
              final: null,
              health: 'UNRECOVERABLE' as Health,
              notRun: n.reason,
            })),
          ]
        : undefined;

    const report = buildReport({
      repo: {
        owner: input.repo.owner,
        name: input.repo.name,
        url: input.repo.url,
        commitSha: commit?.sha ?? null,
        commitDate: commit?.date ?? null,
      },
      health,
      ecosystem: primary?.eco.id ?? null,
      analysis: primary?.analysis ?? null,
      baseline: primary?.baseline ?? null,
      final: primary?.final ?? null,
      projects: reportProjects,
      staticOnly: runs.length > 0 && runs.every((r) => r.eco.verification === 'static'),
      staticIssues,
      attempts: this.attempts,
      changes,
      patch,
      warnings,
      durationMs: this.clock.now() - this.startedAt,
      now: new Date(this.clock.now()),
      error: error ? { code: error.code, message: error.message } : undefined,
      detection: primary?.detection,
    });
    const extra = runs
      .filter((r) => (r.baselineChecks?.length ?? 0) + (r.finalChecks?.length ?? 0) > 0 || r.probe)
      .map((r) =>
        projectExtraVerification(r.folder, r.baselineChecks ?? [], r.finalChecks ?? [], r.probe ?? null),
      );
    if (extra.length) {
      report.extraVerification = extra;
      for (const msg of checkRegressions(extra)) {
        report.warnings.push(`Regression: ${msg}`);
        this.log(`Regression: ${msg}`, 'warn', 'report');
      }
    }
    if (this.intel) {
      const llmUsage = this.deps.llm?.usage?.() ?? null;
      const budgetNote = this.deps.llm instanceof BudgetedLlm ? this.deps.llm.budget.exhausted : null;
      if (budgetNote) this.limitsReached.add(budgetNote);
      if (this.vulnLookup?.failed)
        this.limitsReached.add(
          'The vulnerability database could not be reached during a re-check; earlier results were kept.',
        );
      report.intel = {
        ...this.intel,
        agents: this.agents,
        llmUsage,
        options: {
          deepAnalysis: this.config.deepAnalysis ?? true,
          autoRepair: this.config.autoRepair ?? true,
        },
        limitsReached: [...this.limitsReached],
      };
      const open = this.intel.findings.filter(
        (f) => f.status !== 'fixed' && (f.severity === 'critical' || f.severity === 'high'),
      );
      if (open.length)
        report.recommendations.push(
          `${open.length} critical/high finding(s) remain open; see the security and findings sections.`,
        );
    }

    this.log(
      `Resurrection report generated: health ${health}, ${changes.length} file(s) in the verified patch.`,
      health === 'REVIVED' ? 'success' : 'info',
      'report',
    );

    let status: PipelineOutcome['status'];
    if (cancelled) {
      status = 'CANCELLED';
      await this.setStatus('CANCELLED', 'Cancelled', {
        report,
        patch,
        errorCode: error!.code,
        errorMessage: error!.message,
      });
    } else if (error && !noSupportedProject) {
      status = 'FAILED';
      await this.setStatus('FAILED', error.message, {
        report,
        patch,
        errorCode: error.code,
        errorMessage: error.message,
      });
    } else {
      status = 'COMPLETED';
      await this.stage('report', 'Writing the resurrection report');
      await this.setStatus('REPORTING', 'Writing the resurrection report');
      this.sm.transition('COMPLETED');
      this.deps.sink.emit({ type: 'status', status: 'COMPLETED', health, message: report.headline });
      await this.deps.reporter.update({
        status: 'COMPLETED',
        health,
        report,
        patch,
        heartbeat: primary?.final ? meanScore(runs.map((r) => r.final?.score)) : this.heartbeat,
        ...(noSupportedProject ? { errorCode: error!.code, errorMessage: error!.message } : {}),
      });
    }
    this.deps.sink.emit({ type: 'done', health, message: report.headline });
    await this.deps.sink.flush?.();
    return { status, health, report, patch, attempts: this.attempts, workspace: ws, changes };
  }
}
