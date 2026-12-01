import type { GraphResult } from './graph';
import { jsSymbols, matchesRoute, pySymbols, type FileSymbols, type FunctionInfo } from './symbols';
import type { Architecture, Finding, Inventory, SymbolSummary } from './types';

const JS_LANGS = new Set(['JavaScript', 'TypeScript']);
const TS_TARGET = /\.(?:ts|tsx|mts|cts)$/;
const JS_TARGET = /\.(?:[cm]?[jt]sx?)$/;

export interface SymbolAnalysis {
  summary: SymbolSummary;
  findings: Finding[];
  byFile: Map<string, FileSymbols>;
}

function finding(f: Omit<Finding, 'source' | 'status' | 'autoRepairSafe'>): Finding {
  return { ...f, autoRepairSafe: false, source: 'static-analysis', status: 'open' };
}

/**
 * Function-level facts and cross-module consistency checks. Every check needs both ends to be known:
 * a missing export is only reported when the target's export list is complete (no `export *`, no CommonJS).
 */
export function analyzeSymbols(
  inventory: Pick<Inventory, 'files'>,
  contents: Map<string, string>,
  graph: GraphResult,
  architecture: Architecture,
): SymbolAnalysis {
  const byFile = new Map<string, FileSymbols>();
  const fns: FunctionInfo[] = [];
  let astFiles = 0;
  let lineScannedFiles = 0;
  for (const f of inventory.files) {
    if ((f.cls !== 'source' && f.cls !== 'test') || !f.language) continue;
    const text = contents.get(f.path);
    if (text === undefined) continue;
    if (JS_LANGS.has(f.language)) {
      const s = jsSymbols(f.path, text);
      byFile.set(f.path, s);
      fns.push(...s.functions);
      astFiles++;
    } else if (f.language === 'Python') {
      fns.push(...pySymbols(f.path, text));
      lineScannedFiles++;
    }
  }

  const findings: Finding[] = [];
  // Named import of something the target module does not export.
  for (const [file, s] of byFile) {
    const resolved = graph.resolved.get(file);
    if (!resolved) continue;
    for (const imp of s.namedImports) {
      const target = resolved.get(imp.spec);
      const t = target ? byFile.get(target) : undefined;
      if (!target || !t || t.star || t.cjs || !JS_TARGET.test(target)) continue;
      for (const name of imp.names) {
        // Default imports of JS modules can be satisfied by interop; only check them for TypeScript targets.
        if (name === 'default' && !TS_TARGET.test(target)) continue;
        if (t.exports.includes(name)) continue;
        findings.push(
          finding({
            fingerprint: `bug/missing-export:${file}:${imp.spec}:${name}`,
            rule: 'bug/missing-export',
            category: 'bug',
            severity: 'high',
            confidence: 'high',
            title: `${file} imports "${name}" from "${imp.spec}", which does not export it`,
            file,
            line: imp.line,
            evidence: `${target} exports: ${t.exports.slice(0, 20).join(', ') || '(nothing)'}`,
            rootCause: 'The export was renamed or removed, or the import names the wrong module.',
            reproduction: `Type-check or bundle ${file}.`,
            suggestedRepair: `Import an existing export from ${target}, or export "${name}" from it.`,
          }),
        );
      }
    }
  }

  // fetch('/api/...') to a Next.js route that does not exist.
  const apiRoutes = architecture.routes.filter((r) => r.framework === 'Next.js').map((r) => r.path);
  if (apiRoutes.length > 0) {
    for (const [file, s] of byFile) {
      for (const f of s.fetches) {
        if (!f.url.startsWith('/api/') || matchesRoute(f.url, f.dynamic, apiRoutes)) continue;
        findings.push(
          finding({
            fingerprint: `bug/broken-api-reference:${file}:${f.url}`,
            rule: 'bug/broken-api-reference',
            category: 'bug',
            severity: 'medium',
            confidence: 'medium',
            title: `${file} calls ${f.url}${f.dynamic ? '…' : ''}, which matches no API route`,
            file,
            line: f.line,
            evidence: `Known API routes: ${[...new Set(apiRoutes)].slice(0, 15).join(', ')}`,
            rootCause: 'The route was moved or renamed, or the URL is built differently at runtime.',
            reproduction: `Request ${f.url} against the running app.`,
            suggestedRepair: 'Point the request at an existing route or add the route.',
          }),
        );
      }
    }
  }

  // prisma.<model> that is not in schema.prisma.
  const prismaModels = architecture.models
    .filter((m) => m.orm === 'Prisma')
    .map((m) => m.name[0]!.toLowerCase() + m.name.slice(1));
  if (prismaModels.length > 0) {
    for (const [file, s] of byFile)
      for (const use of s.prismaModels) {
        if (prismaModels.includes(use.model)) continue;
        findings.push(
          finding({
            fingerprint: `bug/unknown-prisma-model:${file}:${use.model}`,
            rule: 'bug/unknown-prisma-model',
            category: 'bug',
            severity: 'high',
            confidence: 'high',
            title: `${file} uses prisma.${use.model}, which is not a model in schema.prisma`,
            file,
            line: use.line,
            evidence: `Models: ${prismaModels.join(', ')}`,
            rootCause:
              'The model was renamed or removed from the schema, or the client accessor is misspelled.',
            reproduction: 'npx prisma generate && tsc --noEmit',
            suggestedRepair: 'Use the accessor of an existing model or add the model with a migration.',
          }),
        );
      }
  }

  const effects: Record<string, number> = {};
  for (const f of fns) for (const e of f.effects) effects[e] = (effects[e] ?? 0) + 1;
  const ranked = [...fns]
    .filter((f) => f.kind !== 'class')
    .sort(
      (a, b) =>
        Number(b.exported) - Number(a.exported) ||
        b.effects.length - a.effects.length ||
        a.file.localeCompare(b.file) ||
        a.line - b.line,
    );
  return {
    summary: {
      astFiles,
      lineScannedFiles,
      functions: fns.filter((f) => f.kind !== 'class').length,
      classes: fns.filter((f) => f.kind === 'class').length,
      exports: [...byFile.values()].reduce((n, s) => n + s.exports.length, 0),
      asyncFunctions: fns.filter((f) => f.async).length,
      effects,
      topFunctions: ranked.slice(0, 300),
    },
    findings,
    byFile,
  };
}
