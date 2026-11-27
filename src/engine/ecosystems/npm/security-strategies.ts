import semver from 'semver';
import type { FileEdit } from '../../core/types';
import type { FixStrategy } from '../types';
import { findDependency, readManifest, serializeManifest, withDependency } from './manifest';

const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml'];

/** Keep the author's range style: exact stays exact, ~ stays ~, everything else becomes ^. */
export function bumpedRange(current: string, version: string): string {
  const r = current.trim();
  if (semver.valid(r)) return version;
  if (r.startsWith('~')) return `~${version}`;
  return `^${version}`;
}

/**
 * Raise a vulnerable direct npm dependency to the smallest release that fixes every known advisory,
 * within the installed major version. Major upgrades are left for human review.
 */
export const npmVulnerableDependency: FixStrategy = {
  id: 'npm-vulnerable-dependency',
  handles: ['vulnerable-dependency'],
  invasiveness: 3,
  async propose(issue, ctx) {
    const d = issue.data ?? {};
    if (d.ecosystem !== 'npm' || !d.package || !d.installed) return [];
    if (!d.fixed) {
      ctx.log(`No fixed release of ${d.package} is published for every advisory; leaving it for review.`);
      return [];
    }
    if (d.sameMajor !== 'true') {
      ctx.log(`Fixing ${d.package} needs a major upgrade to ${d.fixed}; not applied automatically.`);
      return [];
    }
    const m = await readManifest(ctx.ws);
    const dep = m ? findDependency(m.json, d.package) : undefined;
    if (!m || !dep) return [];
    const p = await ctx.registry.packument(d.package);
    if (!p?.versions.includes(d.fixed)) {
      ctx.log(`${d.package}@${d.fixed} is not available in the registry; not proposing it.`);
      return [];
    }
    const range = bumpedRange(dep.range, d.fixed);
    if (range === dep.range) return [];
    const section = dep.section === 'peerDependencies' ? 'dependencies' : dep.section;
    const pkgEdit: FileEdit = {
      path: 'package.json',
      content: serializeManifest(m, withDependency(m.json, section, d.package, range)),
    };
    let hasLock = false;
    for (const l of LOCKFILES) if (await ctx.ws.exists(l)) hasLock = true;
    const lock = hasLock ? await ctx.sandbox.regenerateLockfile([pkgEdit]) : null;
    if (hasLock && !lock) {
      ctx.log(`Could not regenerate the lockfile for ${d.package}@${range}; not proposing a stale lockfile.`);
      return [];
    }
    return [
      {
        strategyId: this.id,
        title: `Upgrade ${d.package} ${d.installed} → ${d.fixed} (security fix)`,
        rationale: `${d.package}@${d.installed} is affected by ${d.advisories?.split(',').join(', ')}. ${d.fixed} is the smallest release in the same major version that fixes all of them; the range becomes "${range}".`,
        edits: lock ? [pkgEdit, lock] : [pkgEdit],
        kind: 'runtime',
      },
    ];
  },
};
