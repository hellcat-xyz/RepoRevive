import path from 'node:path';
import type { Issue, IssueKind } from '../core/types';
import type { Workspace } from '../core/workspace';
import { caseOnlyImportFix } from './graph';
import { extractImports } from './imports';
import { classify } from './inventory';
import { scanSource } from './rules';
import { jsSymbols } from './symbols';
import type { Finding } from './types';

const posix = path.posix;
const JS_PROBES = [
  '',
  '.ts',
  '.tsx',
  '.d.ts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
  '.json',
  '.vue',
  '.svelte',
  '/index.ts',
  '/index.tsx',
  '/index.js',
  '/index.jsx',
  '/index.mjs',
  '/index.cjs',
];

/** Rule -> repair-loop issue kind. Only class A/B findings with these rules become issues. */
export const FINDING_ISSUE_KIND: Record<string, IssueKind> = {
  'bug/broken-import': 'broken-import',
  'bug/missing-export': 'missing-export',
  'bug/async-foreach': 'code-defect',
  'bug/mutable-default-argument': 'code-defect',
};

/** Case-exact existence check (host file systems may be case-insensitive; Linux and CI are not). */
export async function existsExact(ws: Workspace, rel: string): Promise<boolean> {
  const segs = rel.split('/').filter(Boolean);
  let dir = '';
  for (let i = 0; i < segs.length; i++) {
    const entries = await ws.list(dir).catch(() => []);
    const hit = entries.find((e) => e.name === segs[i]);
    if (!hit) return false;
    if (i < segs.length - 1 && hit.type !== 'dir') return false;
    dir = dir ? `${dir}/${segs[i]}` : segs[i]!;
  }
  return segs.length > 0;
}

interface Tracked {
  fingerprint: string;
  kind: IssueKind;
  finding: Finding;
  /** Project-relative file. */
  file: string;
  spec?: string;
  name?: string;
  fixSpec?: string | null;
  candidate?: string;
}

/** Project-relative path, or null when the file belongs to another project. */
function relTo(folder: string, file: string, otherFolders: string[]): string | null {
  if (folder) return file.startsWith(folder + '/') ? file.slice(folder.length + 1) : null;
  return otherFolders.some((o) => o && file.startsWith(o + '/')) ? null : file;
}

/**
 * Turns class A/B static findings of one project into repair-loop issues and re-checks them against the current
 * workspace on every verification, so a fix is accepted only when the finding is really gone (and nothing that
 * passed before regressed). Fingerprints are line-independent: `finding:<rule>:<file>[:<spec>[:<name>]]`.
 */
export class FindingTracker {
  private readonly tracked: Tracked[] = [];

  constructor(
    findings: Finding[],
    folder: string,
    otherFolders: string[],
    byLowerPath: Map<string, string[]>,
  ) {
    const seen = new Set<string>();
    for (const f of findings) {
      const kind = FINDING_ISSUE_KIND[f.rule];
      if (!kind || !f.file || (f.repairClass !== 'A' && f.repairClass !== 'B')) continue;
      const file = relTo(folder, f.file, otherFolders);
      if (file === null) continue;
      const parts = f.fingerprint.split(':');
      const t: Tracked = { fingerprint: '', kind, finding: f, file };
      if (f.rule === 'bug/broken-import') {
        t.spec = parts.slice(2).join(':');
        const dir = posix.dirname(f.file) === '.' ? '' : posix.dirname(f.file);
        const candidate = posix.normalize(dir ? `${dir}/${t.spec}` : t.spec);
        t.fixSpec = caseOnlyImportFix(
          { file: f.file, spec: t.spec, candidate, language: classify(f.file).language ?? '' },
          byLowerPath,
        );
        t.candidate = relTo(folder, candidate, otherFolders) ?? undefined;
        t.fingerprint = `finding:${f.rule}:${file}:${t.spec}`;
      } else if (f.rule === 'bug/missing-export') {
        t.name = parts.at(-1);
        t.spec = parts.slice(2, -1).join(':');
        t.fingerprint = `finding:${f.rule}:${file}:${t.spec}:${t.name}`;
      } else t.fingerprint = `finding:${f.rule}:${file}`;
      if (seen.has(t.fingerprint)) continue;
      seen.add(t.fingerprint);
      this.tracked.push(t);
    }
  }

  /** Root-relative finding fingerprint -> issue fingerprint, so the report can mark fixed findings. */
  mapping(): Map<string, string> {
    return new Map(this.tracked.map((t) => [t.finding.fingerprint, t.fingerprint]));
  }

  get size(): number {
    return this.tracked.length;
  }

  private async stillPresent(ws: Workspace, t: Tracked): Promise<boolean> {
    const text = await ws.current(t.file).catch(() => null);
    if (text === null) return false;
    const language = classify(t.file).language ?? '';
    if (t.kind === 'broken-import') {
      if (!extractImports(language, t.file, text).some((i) => i.spec === t.spec)) return false;
      if (!t.candidate) return true;
      for (const probe of JS_PROBES) if (await existsExact(ws, t.candidate + probe)) return false;
      return true;
    }
    if (t.kind === 'missing-export') {
      const sym = jsSymbols(t.file, text);
      const imp = sym.namedImports.find((i) => i.spec === t.spec && i.names.includes(t.name!));
      if (!imp) return false;
      const dir = posix.dirname(t.file) === '.' ? '' : posix.dirname(t.file);
      const base = posix.normalize(dir ? `${dir}/${t.spec}` : t.spec!).replace(/\.(?:m?js|cjs|jsx)$/, '');
      for (const probe of JS_PROBES) {
        const target = await ws.current(base + probe).catch(() => null);
        if (target === null) continue;
        const ts = jsSymbols(base + probe, target);
        return !(ts.exports.includes(t.name!) || ts.star || ts.cjs);
      }
      return true;
    }
    return scanSource(t.file, language, text, classify(t.file).cls === 'test').some(
      (x) => x.rule === t.finding.rule,
    );
  }

  async issues(ws: Workspace): Promise<Issue[]> {
    const out: Issue[] = [];
    for (const t of this.tracked) {
      if (!(await this.stillPresent(ws, t))) continue;
      const f = t.finding;
      out.push({
        kind: t.kind,
        fingerprint: t.fingerprint,
        step: 'static',
        severity: f.severity === 'critical' || f.severity === 'high' ? 'error' : 'warning',
        title: f.title,
        evidence: f.evidence,
        data: {
          rule: f.rule,
          repairClass: f.repairClass ?? 'C',
          file: t.file,
          ...(t.spec ? { spec: t.spec } : {}),
          ...(t.name ? { name: t.name } : {}),
          ...(t.fixSpec ? { fixSpec: t.fixSpec } : {}),
        },
        diagnostic: { category: f.rule, message: f.title, file: t.file },
      });
    }
    return out;
  }
}
