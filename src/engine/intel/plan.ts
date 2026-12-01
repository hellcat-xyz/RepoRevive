import type { AttemptRecord, Issue } from '../core/types';
import { STEP_NAMES } from '../core/types';
import type { Finding, FindingSeverity, PlanAction, PlanItem, PlanRisk, RepairPlan } from './types';
import { SEVERITY_ORDER } from './types';

/** Issues derived from static findings: repaired after runtime failures, before security upgrades. */
const FINDING_KINDS: ReadonlySet<string> = new Set(['broken-import', 'missing-export', 'code-defect']);

/**
 * Rank used by both the plan and the repair loop: install/static → build → test, then severity.
 * Security upgrades come last so they are verified on top of a project that installs.
 */
export function planRank(issue: Pick<Issue, 'step' | 'severity' | 'kind'>): number {
  const step = issue.step === 'static' ? 0 : STEP_NAMES.indexOf(issue.step);
  const sev = { critical: 0, error: 1, warning: 2, info: 3 }[issue.severity];
  const late = issue.kind === 'vulnerable-dependency' ? 100 : FINDING_KINDS.has(issue.kind) ? 50 : 0;
  return late + step * 10 + sev;
}

export function sortByPlan<T extends Pick<Issue, 'step' | 'severity' | 'kind'>>(issues: T[]): T[] {
  return [...issues].sort((a, b) => planRank(a) - planRank(b));
}

const ISSUE_SEVERITY: Record<Issue['severity'], FindingSeverity> = {
  critical: 'critical',
  error: 'high',
  warning: 'medium',
  info: 'low',
};

/** Files an issue is likely to change, used to detect conflicting items. */
function touches(issue: Issue): string[] {
  if (
    issue.kind === 'vulnerable-dependency' ||
    /peer|lockfile|missing-version|missing-module|dependency|types-incompatible|node-sass/.test(issue.kind)
  )
    return [issue.data?.source?.endsWith('.txt') ? issue.data.source : 'manifest'];
  if (issue.kind === 'outdated-ci') return [issue.data?.path ?? '.github/workflows'];
  return issue.diagnostic?.file ? [issue.diagnostic.file] : [];
}

export interface PlanInput {
  issues: { project: string; issue: Issue; automatable: boolean }[];
  findings: Finding[];
  attempts?: AttemptRecord[];
}

/**
 * Deterministic planner. Groups by root cause, orders by stage and severity, and decides which items
 * are automatic and which need a human. Pure: the same input always gives the same plan.
 */
export function buildRepairPlan(input: PlanInput): RepairPlan {
  const items: PlanItem[] = [];
  const installItem = new Map<string, string>();
  const ordered = [...input.issues].sort(
    (a, b) =>
      a.project.localeCompare(b.project) ||
      planRank(a.issue) - planRank(b.issue) ||
      a.issue.fingerprint.localeCompare(b.issue.fingerprint),
  );
  const seen = new Set<string>();
  for (const { project, issue, automatable } of ordered) {
    const key = `${project}\0${issue.fingerprint}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const id = `P${items.length + 1}`;
    const human =
      !automatable || (issue.kind === 'vulnerable-dependency' && issue.data?.sameMajor !== 'true');
    const risk: PlanRisk =
      issue.kind === 'vulnerable-dependency' || /dependency|peer|missing-module|node-sass/.test(issue.kind)
        ? 'medium'
        : /typescript|compile|build|test|syntax|api-change|unknown/.test(issue.kind)
          ? 'high'
          : 'low';
    const dependsOn: string[] = [];
    if (issue.step === 'build' || issue.step === 'test') {
      const inst = installItem.get(project);
      if (inst) dependsOn.push(inst);
    }
    if (issue.step === 'install' && !installItem.has(project)) installItem.set(project, id);
    items.push({
      id,
      title: issue.title,
      project,
      fingerprints: [issue.fingerprint],
      category: issue.kind,
      severity: ISSUE_SEVERITY[issue.severity],
      action: human ? 'human-review' : issue.data?.repairClass === 'B' ? 'ai-assisted' : 'auto-repair',
      risk: issue.data?.repairClass === 'B' ? 'medium' : risk,
      reason:
        issue.data?.repairClass === 'B' && !human
          ? 'Static finding (class B): an AI proposal is tried only with a passing test suite, a new or changed test and an independent review; the sandbox decides.'
          : human
            ? issue.kind === 'vulnerable-dependency'
              ? 'The fix needs a major version upgrade or has no published release; review required.'
              : 'No automatic strategy handles this issue; manual follow-up.'
            : `Detected by ${issue.step === 'static' ? 'static checks' : `the ${issue.step} step`}; an automatic strategy exists and every candidate is verified in the sandbox.`,
      dependsOn,
      conflictsWith: [],
      status: 'planned',
    });
  }

  // Findings not already covered by an issue: grouped by rule and package.
  const groups = new Map<string, Finding[]>();
  const issueFps = new Set(items.flatMap((i) => i.fingerprints));
  for (const f of input.findings) {
    // Tracked by a repair-loop issue (class A/B): the issue item above already covers it.
    if (f.issueFingerprint && issueFps.has(f.issueFingerprint)) continue;
    if (
      f.category === 'dependency' &&
      items.some((i) => i.category === 'vulnerable-dependency' && i.title.startsWith(`${f.package}@`))
    )
      continue;
    const k = `${f.project ?? ''}\0${f.rule}\0${f.category === 'dependency' ? (f.package ?? '') : (f.file ?? '')}`;
    groups.set(k, [...(groups.get(k) ?? []), f]);
  }
  const findingItems = [...groups.values()]
    .map((fs) => {
      const worst = [...fs].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])[0]!;
      // Security-sensitive by category or by rule id, so a mislabelled finding can never become automatic.
      const sensitive = fs.some(
        (f) => f.category === 'security' || f.category === 'secret' || /^(?:security|secret)\//.test(f.rule),
      );
      const action: PlanAction =
        worst.severity === 'info' || (worst.category === 'architecture' && worst.confidence === 'low')
          ? 'informational'
          : sensitive
            ? 'human-review'
            : worst.repairClass === 'A' || (worst.repairClass === undefined && worst.autoRepairSafe)
              ? 'auto-repair'
              : worst.repairClass === 'B'
                ? 'ai-assisted'
                : 'human-review';
      return { fs, worst, action, sensitive };
    })
    .sort(
      (a, b) =>
        SEVERITY_ORDER[a.worst.severity] - SEVERITY_ORDER[b.worst.severity] ||
        a.worst.fingerprint.localeCompare(b.worst.fingerprint),
    );
  for (const { fs, worst, action, sensitive } of findingItems) {
    items.push({
      id: `P${items.length + 1}`,
      title:
        fs.length > 1
          ? `${worst.title.replace(/ \([^)]*:\d+\)$/, '')} (${fs.length} locations)`
          : worst.title,
      project: worst.project ?? '',
      fingerprints: fs.map((f) => f.fingerprint),
      category: worst.rule,
      severity: worst.severity,
      action,
      risk: sensitive ? 'high' : worst.confidence === 'high' ? 'low' : 'medium',
      reason:
        action === 'informational'
          ? 'Informational; no change proposed.'
          : sensitive
            ? 'Security-sensitive: RepoRevive reports it with evidence but does not rewrite security or authentication code automatically.'
            : worst.confidence !== 'high'
              ? `Confidence ${worst.confidence}: needs human confirmation before changing code.`
              : 'No verified automatic fix exists for this finding yet.',
      dependsOn: [],
      conflictsWith: [],
      status: 'planned',
    });
  }

  // Conflicts: automatic items that edit the same file are applied one at a time, each re-verified.
  const byFile = new Map<string, string[]>();
  for (const { project, issue } of ordered) {
    const item = items.find((i) => i.project === project && i.fingerprints.includes(issue.fingerprint));
    if (!item || item.action !== 'auto-repair') continue;
    for (const t of touches(issue)) {
      const k = `${project}\0${t}`;
      byFile.set(k, [...(byFile.get(k) ?? []), item.id]);
    }
  }
  for (const ids of byFile.values())
    if (ids.length > 1)
      for (const id of ids)
        items.find((i) => i.id === id)!.conflictsWith.push(...ids.filter((x) => x !== id));
  for (const i of items) i.conflictsWith = [...new Set(i.conflictsWith)].sort();

  if (input.attempts) applyAttempts(items, input.attempts);
  return {
    items,
    summary: {
      autoRepair: items.filter((i) => i.action === 'auto-repair').length,
      aiAssisted: items.filter((i) => i.action === 'ai-assisted').length,
      humanReview: items.filter((i) => i.action === 'human-review').length,
      informational: items.filter((i) => i.action === 'informational').length,
    },
  };
}

/** Update item status from attempts (mutates and returns `items`). */
export function applyAttempts(items: PlanItem[], attempts: AttemptRecord[]): PlanItem[] {
  for (const i of items) {
    const mine = attempts.filter(
      (a) => (a.project ?? '') === i.project && i.fingerprints.includes(a.fingerprint),
    );
    if (mine.some((a) => a.status === 'VERIFIED' || a.status === 'VERIFIED_STATIC')) i.status = 'repaired';
    else if (mine.some((a) => a.status === 'REVERTED' || a.status === 'ERROR')) i.status = 'attempted';
    else if (mine.length) i.status = 'open';
  }
  return items;
}
