import type { FixStrategy } from '../types';

const PIN_RE = (name: string) =>
  new RegExp(`^(\\s*${name.replace(/[-_.]/g, '[-_.]')}(?:\\[[^\\]]*\\])?\\s*==\\s*)([0-9][^\\s;,#]*)`, 'im');

/** Rewrite `name==old` to `name==fixed` in one requirements file. Pure. */
export function bumpRequirement(text: string, name: string, from: string, to: string): string | null {
  const re = PIN_RE(name);
  const m = re.exec(text);
  if (!m || m[2] !== from) return null;
  return text.replace(re, `$1${to}`);
}

/**
 * Raise a vulnerable pinned requirement (`name==x` in requirements*.txt) to the smallest release that
 * fixes every known advisory within the installed major version.
 */
export const pythonVulnerableRequirement: FixStrategy = {
  id: 'python-vulnerable-requirement',
  handles: ['vulnerable-dependency'],
  invasiveness: 3,
  async propose(issue, ctx) {
    const d = issue.data ?? {};
    if (d.ecosystem !== 'PyPI' || !d.package || !d.installed || !d.source) return [];
    if (!/(?:^|\/)requirements[\w.-]*\.txt$/.test(d.source)) {
      ctx.log(`${d.package} is pinned in ${d.source}; only requirements files are upgraded automatically.`);
      return [];
    }
    if (!d.fixed || d.sameMajor !== 'true') {
      ctx.log(
        `Fixing ${d.package} needs ${d.fixed ? `a major upgrade to ${d.fixed}` : 'a release that does not exist yet'}; not applied automatically.`,
      );
      return [];
    }
    const p = await ctx.registry.packument(d.package);
    if (p && !p.versions.includes(d.fixed)) {
      ctx.log(`${d.package}==${d.fixed} is not on PyPI; not proposing it.`);
      return [];
    }
    const text = await ctx.ws.current(d.source);
    const next = text === null ? null : bumpRequirement(text, d.package, d.installed, d.fixed);
    if (next === null) return [];
    return [
      {
        strategyId: this.id,
        title: `Upgrade ${d.package} ${d.installed} → ${d.fixed} (security fix)`,
        rationale: `${d.package}==${d.installed} is affected by ${d.advisories?.split(',').join(', ')}. ${d.fixed} is the smallest release in the same major version that fixes all of them.`,
        edits: [{ path: d.source, content: next }],
        kind: 'runtime',
      },
    ];
  },
};
