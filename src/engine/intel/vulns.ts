import semver from 'semver';
import type { Advisory, VulnerabilityDatabase } from '../core/ports';
import type { Issue } from '../core/types';
import type { Workspace } from '../core/workspace';
import { installedDependencies, type InstalledDep, type OsvEcosystem } from './lockfiles';
import type { Finding, FindingSeverity } from './types';

/** Dotted numeric comparison used for PyPI/Maven release versions (pre-release suffixes sort first). */
export function compareLoose(a: string, b: string): number {
  const parse = (v: string) => {
    const m = /^(\d+(?:\.\d+)*)(.*)$/.exec(v.replace(/^v/, ''));
    return { nums: (m?.[1] ?? '0').split('.').map(Number), rest: m?.[2] ?? '' };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d !== 0) return d;
  }
  if (x.rest === y.rest) return 0;
  if (!x.rest) return 1;
  if (!y.rest) return -1;
  return x.rest < y.rest ? -1 : 1;
}

export function compareVersions(ecosystem: OsvEcosystem | string, a: string, b: string): number {
  if (ecosystem === 'npm' || ecosystem === 'crates.io' || ecosystem === 'Go') {
    const x = semver.parse(a.replace(/^v/, '')) ?? semver.coerce(a, { includePrerelease: true });
    const y = semver.parse(b.replace(/^v/, '')) ?? semver.coerce(b, { includePrerelease: true });
    if (x && y) return semver.compare(x, y);
  }
  return compareLoose(a, b);
}

export function majorOf(ecosystem: string, v: string): number {
  const nums = v
    .replace(/^v/, '')
    .split('.')
    .map((n) => parseInt(n, 10));
  // 0.x releases: the minor acts as the breaking-change boundary (semver and Cargo convention).
  if ((ecosystem === 'npm' || ecosystem === 'crates.io' || ecosystem === 'Go') && nums[0] === 0)
    return nums[1] ?? 0;
  return nums[0] ?? 0;
}

/**
 * Smallest version that fixes every advisory affecting `installed`, or null when some advisory has no
 * fixed version above the installed one. `sameMajor` tells whether the jump stays compatible.
 */
export function minimalFix(
  ecosystem: string,
  installed: string,
  advisories: Pick<Advisory, 'fixed'>[],
): { version: string; sameMajor: boolean } | null {
  let target: string | null = null;
  for (const a of advisories) {
    const candidates = a.fixed
      .filter((f) => compareVersions(ecosystem, f, installed) > 0)
      .sort((x, y) => compareVersions(ecosystem, x, y));
    // Prefer a fix in the installed major line when the advisory has one.
    const inLine = candidates.find((f) => majorOf(ecosystem, f) === majorOf(ecosystem, installed));
    const pick = inLine ?? candidates[0];
    if (!pick) return null;
    if (target === null || compareVersions(ecosystem, pick, target) > 0) target = pick;
  }
  if (target === null) return null;
  return { version: target, sameMajor: majorOf(ecosystem, target) === majorOf(ecosystem, installed) };
}

const SEV_RANK: Record<Advisory['severity'], number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  unknown: 2,
};

function worst(advisories: Advisory[]): FindingSeverity {
  const s =
    [...advisories].sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity])[0]?.severity ?? 'unknown';
  return s === 'unknown' ? 'medium' : s;
}

export const AUTO_FIX_ECOSYSTEMS = new Set(['npm', 'PyPI']);

export function vulnerabilityFinding(dep: InstalledDep, advisories: Advisory[]): Finding {
  const fix = minimalFix(dep.ecosystem, dep.version, advisories);
  const ids = advisories.map((a) => a.id);
  const severity = worst(advisories);
  const where = dep.folder ? `${dep.folder}: ` : '';
  const repair = !fix
    ? 'No fixed release is published for at least one advisory. Consider replacing the package or mitigating the vulnerable code path.'
    : fix.sameMajor
      ? `Upgrade ${dep.name} from ${dep.version} to ${fix.version} (same major version).`
      : `Upgrade ${dep.name} to ${fix.version}. This crosses a major version: review the changelog for breaking changes before upgrading.`;
  return {
    fingerprint: `dependency/vulnerable:${dep.folder}:${dep.ecosystem}:${dep.name}@${dep.version}`,
    rule: 'dependency/vulnerable',
    category: 'dependency',
    severity,
    confidence: 'high',
    title: `${where}${dep.name}@${dep.version} has ${advisories.length} known vulnerabilit${advisories.length === 1 ? 'y' : 'ies'}${dep.direct ? '' : ' (transitive)'}`,
    project: dep.folder,
    package: dep.name,
    ecosystem: dep.ecosystem,
    file: dep.source,
    evidence: advisories
      .slice(0, 8)
      .map(
        (a) =>
          `${a.id}${a.aliases.length ? ` (${a.aliases.slice(0, 2).join(', ')})` : ''} [${a.severity}]: ${a.summary}`,
      )
      .join('\n'),
    rootCause: `The ${dep.direct ? 'declared' : 'transitively installed'} version ${dep.version} is listed as affected in the OSV database.`,
    reproduction: `OSV query: ${dep.ecosystem} ${dep.name} ${dep.version}`,
    suggestedRepair: dep.direct
      ? repair
      : `${repair} It is a transitive dependency: upgrade the direct dependency that pulls it in, or add an override/resolution.`,
    autoRepairSafe: dep.direct && !!fix?.sameMajor && AUTO_FIX_ECOSYSTEMS.has(dep.ecosystem),
    source: 'osv',
    status: 'open',
    references: ids,
  };
}

export function vulnerabilityIssue(dep: InstalledDep, advisories: Advisory[]): Issue {
  const fix = minimalFix(dep.ecosystem, dep.version, advisories);
  const sev = worst(advisories);
  return {
    kind: 'vulnerable-dependency',
    fingerprint: `vulnerable-dependency:${dep.ecosystem}:${dep.name}`,
    step: 'static',
    severity: sev === 'critical' || sev === 'high' ? 'error' : 'warning',
    title: `${dep.name}@${dep.version} has ${advisories.length} known vulnerabilit${advisories.length === 1 ? 'y' : 'ies'}`,
    evidence: advisories
      .slice(0, 5)
      .map((a) => `${a.id}: ${a.summary}`)
      .join('\n'),
    data: {
      package: dep.name,
      installed: dep.version,
      ecosystem: dep.ecosystem,
      source: dep.source,
      fixed: fix?.version ?? '',
      sameMajor: String(!!fix?.sameMajor),
      advisories: advisories.map((a) => a.id).join(','),
    },
    diagnostic: {
      category: 'vulnerability',
      message: `${dep.name}@${dep.version}`,
      file: dep.source,
      resources: advisories.map((a) => a.url).slice(0, 5),
    },
  };
}

/**
 * Cached advisory lookups for one job. `issuesFor` re-reads the project's lockfiles each time, so a
 * verification after a version bump checks the new version. If the database cannot be reached, the
 * previous issues for that project are returned so a fix is never accepted on missing data.
 */
export class VulnerabilityLookup {
  private readonly cache = new Map<string, Advisory[]>();
  private readonly lastIssues = new Map<string, Issue[]>();
  failed = false;

  constructor(private readonly db: VulnerabilityDatabase) {}

  private key(d: Pick<InstalledDep, 'ecosystem' | 'name' | 'version'>) {
    return `${d.ecosystem}\0${d.name}\0${d.version}`;
  }

  async advisories(deps: InstalledDep[]): Promise<Map<InstalledDep, Advisory[]>> {
    const missing = deps.filter((d) => !this.cache.has(this.key(d)));
    const unique = [...new Map(missing.map((d) => [this.key(d), d])).values()];
    if (unique.length) {
      const res = await this.db.query(
        unique.map((d) => ({ ecosystem: d.ecosystem, name: d.name, version: d.version })),
      );
      unique.forEach((d, i) => this.cache.set(this.key(d), res[i] ?? []));
    }
    return new Map(deps.map((d) => [d, this.cache.get(this.key(d)) ?? []]));
  }

  /** Issues for the direct dependencies of the project rooted at `ws`. `id` distinguishes projects. */
  async issuesFor(ws: Workspace, id: string, ecosystem?: OsvEcosystem): Promise<Issue[]> {
    try {
      const deps = (await installedDependencies(ws, [''])).filter(
        (d) => d.direct && (!ecosystem || d.ecosystem === ecosystem),
      );
      const found = await this.advisories(deps);
      const issues: Issue[] = [];
      const seen = new Set<string>();
      for (const [dep, adv] of found) {
        if (adv.length === 0) continue;
        const issue = vulnerabilityIssue(dep, adv);
        if (seen.has(issue.fingerprint)) continue;
        seen.add(issue.fingerprint);
        issues.push(issue);
      }
      this.lastIssues.set(id, issues);
      return issues;
    } catch {
      this.failed = true;
      return this.lastIssues.get(id) ?? [];
    }
  }
}
