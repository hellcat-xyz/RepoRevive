import type { Assurance, Finding, RepairClass } from './types';

export interface Repairability {
  repairClass: RepairClass;
  risk: 'low' | 'medium' | 'high';
  requiredVerification: string[];
  humanReview: boolean;
  assurance: Assurance;
}

const RUNTIME_CHECKS = ['install', 'build', 'test (no regression)', 'finding re-scan'];

/** Rules whose findings may be repaired by the AI developer (class B), under the stricter policy. */
export const AI_REPAIRABLE_RULES: ReadonlySet<string> = new Set([
  'bug/broken-import',
  'bug/missing-export',
  'bug/async-foreach',
  'bug/mutable-default-argument',
]);

/** Request-controlled values next to the dangerous call make a pattern "probable" instead of "potential". */
const TAINT_RE =
  /\breq(?:uest)?\.(?:params|query|body|headers|cookies)\b|\bsys\.argv\b|\binput\s*\(|\bargs\.\w+|\bFormValue\(|\bgetParameter\(/;

export function assuranceOf(
  f: Pick<Finding, 'category' | 'confidence' | 'severity' | 'source' | 'evidence' | 'rule'>,
): Assurance {
  if (f.severity === 'info') return 'informational';
  if (f.source === 'osv') return 'confirmed'; // a published advisory lists the installed version
  if (f.category === 'secret') return f.confidence === 'high' ? 'confirmed' : 'probable';
  if (f.category === 'security') return TAINT_RE.test(f.evidence) ? 'probable' : 'potential';
  return f.confidence === 'high' ? 'confirmed' : f.confidence === 'medium' ? 'probable' : 'potential';
}

/**
 * Pure classification of a finding. Security, secrets and anything below high confidence never become
 * automatic; AI repair is limited to a small set of precise bug rules.
 */
export function classifyFinding(f: Finding, opts: { caseOnlyImportFix?: boolean } = {}): Repairability {
  const assurance = assuranceOf(f);
  const human = (risk: Repairability['risk'], verification: string[] = ['manual review']): Repairability => ({
    repairClass: 'C',
    risk,
    requiredVerification: verification,
    humanReview: true,
    assurance,
  });
  if (f.category === 'security' || f.category === 'secret')
    return human('high', ['manual review', 'targeted security test']);
  if (f.category === 'architecture' || f.severity === 'info') return human('low');
  if (f.rule === 'dependency/vulnerable')
    return f.autoRepairSafe
      ? {
          repairClass: 'A',
          risk: 'medium',
          requiredVerification: [...RUNTIME_CHECKS, 'advisory re-check'],
          humanReview: false,
          assurance,
        }
      : human('medium', ['manual upgrade', ...RUNTIME_CHECKS]);
  if (f.rule === 'configuration/undocumented-env')
    return {
      repairClass: 'A',
      risk: 'low',
      requiredVerification: ['static re-scan of env references'],
      humanReview: false,
      assurance,
    };
  if (f.rule === 'bug/broken-import' && opts.caseOnlyImportFix)
    return {
      repairClass: 'A',
      risk: 'low',
      requiredVerification: RUNTIME_CHECKS,
      humanReview: false,
      assurance,
    };
  if (AI_REPAIRABLE_RULES.has(f.rule) && f.confidence !== 'low')
    return {
      repairClass: 'B',
      risk: 'medium',
      requiredVerification: [...RUNTIME_CHECKS, 'new or changed test', 'independent AI review'],
      humanReview: true,
      assurance,
    };
  return human(f.severity === 'critical' || f.severity === 'high' ? 'high' : 'medium');
}
