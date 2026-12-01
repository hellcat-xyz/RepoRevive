import { z } from 'zod';
import { createGitPatch } from '../core/patch';
import type { FileEdit, Issue } from '../core/types';
import type { FixStrategy, StrategyContext } from '../ecosystems/types';
import { redactSecrets } from '../intel/secrets';
import { LlmBudgetExceededError } from './budget';
import { buildLlmContext } from './context';
import { checkEditIntegrity } from './integrity';
import { isAllowedLlmPath } from './paths';

export { isAllowedLlmPath } from './paths';
export { referencedFiles } from './context';

const MAX_TOTAL_EDIT_BYTES = 40_000;
/** Whole-file writes are limited to new files or files up to this size. */
export const MAX_WHOLE_FILE_BYTES = 20_000;
export const DEFAULT_LLM_MAX_PER_ISSUE = 3;
export const LLM_STRATEGY_ID = 'llm-source-fix';

const SearchReplace = z.object({
  path: z.string().min(1).max(300),
  search: z.string().max(12_000),
  replace: z.string().max(12_000),
});
const WholeFile = z.object({
  path: z.string().min(1).max(300),
  content: z.string().max(MAX_WHOLE_FILE_BYTES),
});

export const LlmOutputSchema = z.object({
  rationale: z.string().min(1).max(2000),
  edits: z
    .array(z.union([SearchReplace, WholeFile]))
    .min(1)
    .max(10),
});

export const LlmReviewSchema = z.object({
  verdict: z.enum(['approve', 'reject']),
  risk: z.enum(['low', 'medium', 'high']),
  concerns: z.array(z.string().max(500)).max(10),
  summary: z.string().max(1000),
});

type LlmEdit = z.infer<typeof LlmOutputSchema>['edits'][number];

/**
 * Turn validated edits into full-file edits. Search/replace must match exactly once; whole-file writes
 * are only allowed for new files or small existing ones. Every path must be allowed, and no resulting
 * file may weaken the project (see `checkEditIntegrity`).
 */
export async function materializeEdits(
  ctx: Pick<StrategyContext, 'ws'>,
  edits: LlmEdit[],
): Promise<{ edits: FileEdit[] } | { error: string }> {
  const files = new Map<string, string | null>();
  const originals = new Map<string, string | null>();
  let total = 0;
  for (const e of edits) {
    if (!isAllowedLlmPath(e.path)) return { error: `Model proposed a disallowed path: ${e.path}` };
    if (!files.has(e.path)) {
      const current = await ctx.ws.current(e.path);
      files.set(e.path, current);
      originals.set(e.path, current);
    }
    const current = files.get(e.path) ?? null;
    if ('content' in e) {
      total += e.content.length;
      if (total > MAX_TOTAL_EDIT_BYTES) return { error: 'Model proposed an edit that is too large.' };
      if (current !== null && current.length > MAX_WHOLE_FILE_BYTES)
        return { error: `Whole-file rewrite of large file ${e.path} refused; use search/replace.` };
      files.set(e.path, e.content);
      continue;
    }
    total += e.replace.length;
    if (total > MAX_TOTAL_EDIT_BYTES) return { error: 'Model proposed an edit that is too large.' };
    if (e.search === '') {
      if (current !== null) return { error: `Empty search for existing file ${e.path}.` };
      files.set(e.path, e.replace);
      continue;
    }
    if (current === null) return { error: `Model referenced missing file ${e.path}.` };
    const first = current.indexOf(e.search);
    if (first === -1) return { error: `Search text not found in ${e.path}.` };
    if (current.indexOf(e.search, first + 1) !== -1)
      return { error: `Search text is ambiguous in ${e.path}.` };
    files.set(e.path, current.slice(0, first) + e.replace + current.slice(first + e.search.length));
  }
  const out: FileEdit[] = [];
  for (const [p, content] of files) {
    if (content === originals.get(p)) continue;
    const violation = checkEditIntegrity(p, originals.get(p) ?? null, content ?? '');
    if (violation) return { error: violation };
    out.push({ path: p, content });
  }
  if (out.length === 0) return { error: 'Model proposed no effective change.' };
  return { edits: out };
}

/** Independent review of a materialised proposal. Fails closed: anything but an explicit approval rejects. */
async function review(
  ctx: StrategyContext,
  issue: Issue,
  log: string,
  rationale: string,
  edits: FileEdit[],
): Promise<{ ok: boolean; reason: string }> {
  const llm = ctx.llm!;
  if (!llm.reviewEdits)
    return { ok: true, reason: 'Reviewer not available for this client; sandbox verification decides.' };
  const before = await Promise.all(
    edits.map(async (e) => ({ path: e.path, before: await ctx.ws.current(e.path) })),
  );
  const diff = createGitPatch(
    before.map((b, i) => ({ path: b.path, before: b.before, after: edits[i]!.content })),
  );
  const started = Date.now();
  let raw: unknown;
  try {
    raw = await llm.reviewEdits({
      issueTitle: issue.title,
      step: issue.step,
      logExcerpt: log.slice(-6000),
      diff: redactSecrets(diff).slice(0, 60_000),
      rationale,
      ecosystem: ctx.ecosystem?.id,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.agent?.({
      role: 'reviewer',
      kind: 'llm',
      status: 'failed',
      summary: `Review unavailable: ${msg}`,
      model: llm.model,
      durationMs: Date.now() - started,
      fingerprint: issue.fingerprint,
    });
    return { ok: false, reason: `Independent review unavailable (${msg}); proposal dropped.` };
  }
  const parsed = LlmReviewSchema.safeParse(raw);
  if (!parsed.success) {
    ctx.agent?.({
      role: 'reviewer',
      kind: 'llm',
      status: 'failed',
      summary: 'Reviewer returned an invalid response.',
      model: llm.model,
      durationMs: Date.now() - started,
      fingerprint: issue.fingerprint,
    });
    return { ok: false, reason: 'Independent review returned an invalid response; proposal dropped.' };
  }
  const r = parsed.data;
  const approved = r.verdict === 'approve' && r.risk !== 'high';
  const summary =
    `${approved ? 'Approved' : 'Rejected'} (risk ${r.risk}): ${r.summary}${r.concerns.length ? ` Concerns: ${r.concerns.join('; ')}` : ''}`.slice(
      0,
      1500,
    );
  ctx.agent?.({
    role: 'reviewer',
    kind: 'llm',
    status: approved ? 'completed' : 'rejected',
    summary,
    model: llm.model,
    durationMs: Date.now() - started,
    fingerprint: issue.fingerprint,
  });
  return { ok: approved, reason: summary };
}

const TEST_PATH_RE =
  /(?:^|\/)(?:tests?|__tests__|spec|specs)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]+\.py$|_test\.(?:py|go)$|Tests?\.(?:java|kt)$/i;
export const isTestPath = (p: string) => TEST_PATH_RE.test(p);

/**
 * Policy for AI repair of static findings (class B): a test suite must exist so the fix is exercised, the client
 * must support independent review, and security/secret/auth findings are never eligible. Returns why not, or null.
 */
export function staticPolicyRefusal(
  issue: Issue,
  ctx: Pick<StrategyContext, 'llm' | 'current'>,
): string | null {
  if (issue.data?.repairClass !== 'B') return 'only class-B findings are repaired with AI.';
  if (/^(?:security|secret)\//.test(issue.data?.rule ?? '')) return 'security findings need human review.';
  const t = ctx.current.steps.test;
  if (t.status === 'skipped' && t.skipReason === 'no-test-suite')
    return 'the project has no test suite to verify the fix.';
  if (t.status !== 'passed')
    return 'the test suite must pass first, so a new test for the fix is really checked.';
  if (!ctx.llm?.reviewEdits) return 'no independent reviewer is available.';
  return null;
}

export const llmSourceFix: FixStrategy = {
  id: LLM_STRATEGY_ID,
  handles: [
    'unknown',
    'missing-module',
    'modern-syntax',
    'types-incompatible',
    'lifecycle-script-failure',
    'broken-upstream-resource',
    'missing-file',
    'typescript-error',
    'dependency-api-change',
    'build-failure',
    'test-failure',
    'compile-error',
    'legacy-syntax',
    'removed-stdlib-api',
    'import-path',
    'missing-feature',
    'build-script-failure',
    'broken-import',
    'missing-export',
    'code-defect',
  ],
  invasiveness: 5,
  async propose(issue: Issue, ctx) {
    if (!ctx.llm) return [];
    // Static findings: only class B, only with a test suite and an independent reviewer (see staticPolicy).
    const staticFinding = issue.step === 'static';
    if (staticFinding) {
      const refusal = staticPolicyRefusal(issue, ctx);
      if (refusal) {
        ctx.log(`AI repair not attempted for "${issue.title}": ${refusal}`);
        return [];
      }
    }
    const earlier = (ctx.attempts ?? []).filter(
      (a) => a.strategyId === LLM_STRATEGY_ID && a.fingerprint === issue.fingerprint,
    );
    const limit = ctx.llmMaxPerIssue ?? DEFAULT_LLM_MAX_PER_ISSUE;
    if (earlier.length >= limit) {
      ctx.log(`AI strategy already tried ${earlier.length} time(s) for "${issue.title}"; not asking again.`);
      return [];
    }

    const step = staticFinding ? null : ctx.current.steps[issue.step as Exclude<Issue['step'], 'static'>];
    const log = redactSecrets(
      step
        ? step.logTail.split(/\r?\n/).slice(-150).join('\n')
        : `Static finding (${issue.data?.rule ?? issue.kind}) in ${issue.data?.file ?? '?'}:\n${issue.evidence}`,
    );
    const { files, tree } = await buildLlmContext(ctx, issue, log);
    const related = files
      .flatMap((f) => ctx.intel?.neighbours(f.path) ?? [])
      .filter((r, i, all) => all.findIndex((x) => x.path === r.path) === i)
      .slice(0, 30);
    const findings = files.flatMap((f) => ctx.intel?.findingsFor(f.path) ?? []).slice(0, 20);
    // Attempts for this issue first, so the model sees what already failed here.
    const all = ctx.attempts ?? [];
    const sameIssue = all.filter((a) => a.fingerprint === issue.fingerprint);
    const others = all.filter((a) => a.fingerprint !== issue.fingerprint);
    const prior = [...others.slice(-3), ...sameIssue].slice(-8);

    const started = Date.now();
    let raw: unknown;
    try {
      raw = await ctx.llm.proposeEdits({
        step: staticFinding ? `static finding ${issue.data?.rule ?? issue.kind}` : issue.step,
        issueTitle: issue.title,
        logExcerpt: log,
        files: files.map((f) => ({ path: f.path, content: redactSecrets(f.content) })),
        tree,
        runtime: ctx.runtime.label,
        ecosystem: ctx.ecosystem?.id,
        packageManager: ctx.ecosystem?.packageManager,
        command: step?.command,
        repoSummary: ctx.intel?.summary,
        related,
        findings,
        priorAttempts: prior.map((a) => ({
          title: a.title,
          status: a.status,
          reason: a.reason?.slice(0, 200),
          ...(a.detail ? { detail: redactSecrets(a.detail.slice(-1500)) } : {}),
        })),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.log(`AI strategy unavailable: ${msg}`);
      ctx.agent?.({
        role: 'developer',
        kind: 'llm',
        status: err instanceof LlmBudgetExceededError ? 'skipped' : 'failed',
        summary: `No proposal: ${msg}`,
        model: ctx.llm.model,
        durationMs: Date.now() - started,
        fingerprint: issue.fingerprint,
      });
      return [];
    }
    const parsed = LlmOutputSchema.safeParse(raw);
    if (!parsed.success) {
      ctx.log('AI strategy returned an invalid response; ignoring it.');
      ctx.agent?.({
        role: 'developer',
        kind: 'llm',
        status: 'failed',
        summary: 'Invalid response (schema validation failed).',
        model: ctx.llm.model,
        durationMs: Date.now() - started,
        fingerprint: issue.fingerprint,
      });
      return [];
    }
    const result = await materializeEdits(ctx, parsed.data.edits);
    if ('error' in result) {
      ctx.log(`AI strategy proposal rejected: ${result.error}`);
      ctx.agent?.({
        role: 'developer',
        kind: 'llm',
        status: 'rejected',
        summary: `Proposal rejected by RepoRevive checks: ${result.error}`,
        model: ctx.llm.model,
        durationMs: Date.now() - started,
        fingerprint: issue.fingerprint,
      });
      return [];
    }
    ctx.agent?.({
      role: 'developer',
      kind: 'llm',
      status: 'completed',
      summary: `Proposed changes to ${result.edits.map((e) => e.path).join(', ')}: ${parsed.data.rationale.slice(0, 300)}`,
      model: ctx.llm.model,
      durationMs: Date.now() - started,
      fingerprint: issue.fingerprint,
    });
    if (staticFinding && !result.edits.some((e) => isTestPath(e.path))) {
      ctx.log('AI proposal for a static finding rejected: it must add or change a test that covers the fix.');
      ctx.agent?.({
        role: 'developer',
        kind: 'llm',
        status: 'rejected',
        summary: 'Rejected: a static-finding repair must add or change a test.',
        model: ctx.llm.model,
        durationMs: Date.now() - started,
        fingerprint: issue.fingerprint,
      });
      return [];
    }
    const verdict = await review(ctx, issue, log, parsed.data.rationale, result.edits);
    if (!verdict.ok) {
      ctx.log(`AI proposal not applied: ${verdict.reason}`);
      return [];
    }
    return [
      {
        strategyId: this.id,
        title: `AI-proposed fix: ${parsed.data.rationale.split(/[.\n]/)[0]!.slice(0, 90)}`,
        rationale: `${parsed.data.rationale}\n\n(Generated by an AI model, reviewed by a separate AI reviewer, and kept only because sandbox verification supported it.)`,
        edits: result.edits,
        kind: 'runtime',
      },
    ];
  },
};
