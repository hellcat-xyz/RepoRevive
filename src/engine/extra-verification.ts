import type { CheckResult, RuntimeProbeResult } from './core/types';
import { type CheckComparison, compareChecks } from './core/verification';
import type { Architecture } from './intel/types';
import { MAX_PROBE_PATHS, PROBE_PATH_RE } from './runtime-probe';

/**
 * Additional verification reported next to install/build/test: type check, lint and vet compared between
 * baseline and final, plus the optional runtime probe. None of it decides whether a single fix is kept.
 */
export interface ProjectExtraVerification {
  /** Project folder ("" = root). */
  project: string;
  checks: CheckComparison[];
  runtimeProbe: RuntimeProbeResult | null;
}

export function projectExtraVerification(
  project: string,
  baseline: readonly CheckResult[],
  final: readonly CheckResult[],
  runtimeProbe: RuntimeProbeResult | null,
): ProjectExtraVerification {
  return { project, checks: compareChecks(baseline, final), runtimeProbe };
}

/** Plain-language regressions across projects, for warnings and the report. */
export function checkRegressions(results: readonly ProjectExtraVerification[]): string[] {
  return results.flatMap((r) =>
    r.checks
      .filter((c) => c.regression)
      .map(
        (c) =>
          `${r.project ? `[${r.project}] ` : ''}${c.label} passed before RepoRevive's changes and is now ${c.final ?? 'not run'}.`,
      ),
  );
}

/**
 * GET paths to probe for one project: discovered static GET routes inside the project folder (no route
 * parameters, no wildcards), re-based to the URL path the framework serves. Always includes "/".
 */
export function probePaths(arch: Architecture | null | undefined, folder: string): string[] {
  const prefix = folder ? `${folder}/` : '';
  const out = new Set<string>(['/']);
  for (const r of arch?.routes ?? []) {
    const methods = r.method.toUpperCase().split(',');
    if (!methods.some((m) => m === 'GET' || m === 'ALL' || m === 'ANY')) continue;
    if (prefix && !r.file.startsWith(prefix)) continue;
    if (!PROBE_PATH_RE.test(r.path) || /[:[\]{}*]/.test(r.path) || r.path.includes('..')) continue;
    out.add(r.path);
    if (out.size >= MAX_PROBE_PATHS) break;
  }
  return [...out];
}
