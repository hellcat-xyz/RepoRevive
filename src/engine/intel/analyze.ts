import type { Workspace } from '../core/workspace';
import { GitIgnore } from './gitignore';
import { analyzeSymbols } from './cross-module';
import { buildGraph, caseOnlyImportFix, type GraphResult } from './graph';
import { classifyFinding } from './repairability';
import type { FileSymbols } from './symbols';
import { buildInventory, EXCLUDED_DIRS, GRAPH_LANGUAGES } from './inventory';
import { installedDependencies } from './lockfiles';
import { envExampleKeys, envReferences, scanDockerfile, scanSource, undocumentedEnvFinding } from './rules';
import { scanEnvFile, scanSecrets } from './secrets';
import type { Coverage, Finding, Inventory, IntelSummary, RepositoryIntel } from './types';
import { SEVERITY_ORDER } from './types';
import { vulnerabilityFinding, type VulnerabilityLookup } from './vulns';

export interface AnalyzeOptions {
  /** Architecture graph, security/bug rules and vulnerability lookups. Inventory always runs. */
  deep: boolean;
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  timeBudgetMs: number;
  now: () => number;
  /** Package managers RepoRevive can install/build/test (others are reported as not executed). */
  executable: ReadonlySet<string>;
  vulns: VulnerabilityLookup | null;
  /** `VULN_DB=off` → "disabled" in coverage. */
  vulnDbDisabled?: boolean;
}

export interface AnalysisResult {
  intel: RepositoryIntel;
  inventory: Inventory;
  graph: GraphResult | null;
  /** JS/TS symbols by repository path (deep analysis only). */
  symbols: Map<string, FileSymbols>;
}

/** Attach the repairability classification; a broken import with a letter-case-only fix is class A. */
function withRepairability(f: Finding, graph: GraphResult | null): Finding {
  let caseOnlyImportFix_ = false;
  if (f.rule === 'bug/broken-import' && graph) {
    const b = graph.broken.find((x) => f.fingerprint === `bug/broken-import:${x.file}:${x.spec}`);
    caseOnlyImportFix_ = !!b && caseOnlyImportFix(b, graph.byLowerPath) !== null;
  }
  return { ...f, ...classifyFinding(f, { caseOnlyImportFix: caseOnlyImportFix_ }) };
}

/** Package managers the existing ecosystem adapters execute. */
export const EXECUTABLE_PACKAGE_MANAGERS: ReadonlySet<string> = new Set([
  'npm',
  'pnpm',
  'Yarn',
  'pip',
  'Poetry',
  'uv',
  'Pipenv',
  'Cargo',
  'Go modules',
  'Maven',
]);

const RULE_LANGUAGES = new Set([...GRAPH_LANGUAGES, 'Vue', 'Svelte', 'Kotlin', 'C#']);
const MAX_FINDINGS = 500;

function readable(cls: string, path: string): boolean {
  if (['source', 'test', 'manifest', 'docker', 'env', 'ci', 'config'].includes(cls)) return true;
  // Key material and schema files without a language mapping.
  return (
    cls === 'other' && /\.(?:pem|key|prisma|properties|tf|tfvars|cfg|conf|ini)$|(?:^|\/)id_[rd]sa$/.test(path)
  );
}

export async function analyzeRepository(ws: Workspace, opts: AnalyzeOptions): Promise<AnalysisResult> {
  const started = opts.now();
  const deadline = started + opts.timeBudgetMs;
  const inventory = await buildInventory(ws, {
    maxFiles: opts.maxFiles,
    maxDepth: 30,
    deadline,
    now: opts.now,
  });
  const gitignore = new GitIgnore((await ws.read('.gitignore', 1024 * 1024).catch(() => null)) ?? '');

  const contents = new Map<string, string>();
  const notAnalyzed = new Map<string, number>();
  const skip = (reason: string) => notAnalyzed.set(reason, (notAnalyzed.get(reason) ?? 0) + 1);
  let total = 0;
  const findings: Finding[] = [];

  if (opts.deep) {
    for (const f of inventory.files) {
      if (!readable(f.cls, f.path)) continue;
      if (opts.now() > deadline) {
        skip('analysis time budget reached');
        continue;
      }
      if (f.size > opts.maxFileBytes) {
        skip(`larger than ${Math.round(opts.maxFileBytes / 1024)} KB`);
        continue;
      }
      if (total + f.size > opts.maxTotalBytes) {
        skip('total analysis byte budget reached');
        continue;
      }
      const text = await ws.read(f.path, opts.maxFileBytes).catch(() => null);
      if (text === null) {
        skip('unreadable');
        continue;
      }
      if (text.includes('\u0000')) {
        skip('binary content');
        continue;
      }
      contents.set(f.path, text);
      total += f.size;
    }
  } else {
    // Inventory-only analysis still needs manifests for package names and frameworks.
    for (const f of inventory.files)
      if (f.cls === 'manifest' && f.size <= opts.maxFileBytes) {
        const t = await ws.read(f.path, opts.maxFileBytes).catch(() => null);
        if (t !== null) contents.set(f.path, t);
      }
  }

  let graph: GraphResult | null = null;
  let symbolFiles = new Map<string, FileSymbols>();
  if (opts.deep) {
    graph = buildGraph({ inventory, contents, gitignore });

    // Broken internal imports (skipped when the listing is incomplete, so a missing file is never a guess).
    if (!inventory.truncated) {
      for (const b of graph.broken.slice(0, 50)) {
        if (b.candidate.split('/').some((s) => EXCLUDED_DIRS.has(s))) continue;
        findings.push({
          fingerprint: `bug/broken-import:${b.file}:${b.spec}`,
          rule: 'bug/broken-import',
          category: 'bug',
          severity: 'high',
          confidence: 'high',
          title: `Import "${b.spec}" in ${b.file} does not resolve to a file`,
          file: b.file,
          line: b.line,
          evidence: `${b.file}:${b.line} imports "${b.spec}"; no file matches ${b.candidate} (checked case-exactly, with ${b.language} extension rules).`,
          rootCause:
            'The imported file was renamed, moved, deleted, or differs in letter case (Linux file systems are case-sensitive).',
          reproduction: `Build or import ${b.file} on Linux.`,
          suggestedRepair: 'Point the import at the existing file or restore the missing module.',
          autoRepairSafe: false,
          source: 'static-analysis',
          status: 'open',
        });
      }
    }
    const symbols = analyzeSymbols(inventory, contents, graph, graph.architecture);
    graph.architecture.symbols = symbols.summary;
    symbolFiles = symbols.byFile;
    findings.push(...symbols.findings.slice(0, 100));

    for (const cycle of graph.architecture.cycles.slice(0, 5)) {
      findings.push({
        fingerprint: `architecture/circular-dependency:${cycle.join('|').slice(0, 300)}`,
        rule: 'architecture/circular-dependency',
        category: 'architecture',
        severity: 'low',
        confidence: 'high',
        title: `Circular import between ${cycle.length} files`,
        file: cycle[0],
        evidence: cycle.join(' ↔ '),
        rootCause:
          'Modules that import each other depend on load order; one side can observe the other half-initialised (undefined exports).',
        suggestedRepair: 'Move the shared part into a module that both import, or invert one dependency.',
        autoRepairSafe: false,
        source: 'static-analysis',
        status: 'open',
      });
    }
    if (graph.architecture.unreferenced.length > 0) {
      findings.push({
        fingerprint: 'architecture/unreferenced-files',
        rule: 'architecture/unreferenced-files',
        category: 'architecture',
        severity: 'info',
        confidence: 'low',
        title: `${graph.architecture.unreferenced.length} JavaScript/TypeScript file(s) not reachable from known entry points`,
        evidence: graph.architecture.unreferenced.slice(0, 20).join('\n'),
        rootCause:
          'No static import chain from an entry point or test reaches these files. They may be dead code, or be loaded dynamically or by tooling.',
        suggestedRepair:
          'Confirm whether they are used before removing anything. RepoRevive never deletes code.',
        autoRepairSafe: false,
        source: 'static-analysis',
        status: 'open',
      });
    }

    const used = new Map<string, string>();
    const documented = new Set<string>();
    const examples: string[] = [];
    const now = new Date(opts.now());
    for (const f of inventory.files) {
      const text = contents.get(f.path);
      if (text === undefined) continue;
      if (findings.length < MAX_FINDINGS) findings.push(...scanSecrets(f.path, text));
      if (f.cls === 'env') {
        if (/(?:example|sample|template|dist)/i.test(f.path)) {
          examples.push(f.path);
          for (const k of envExampleKeys(text)) documented.add(k);
        } else {
          const e = scanEnvFile(f.path, text);
          if (e) findings.push(e);
        }
      }
      if (f.cls === 'docker' && /Dockerfile|\.dockerfile$/i.test(f.path))
        findings.push(...scanDockerfile(f.path, text, now));
      if ((f.cls === 'source' || f.cls === 'test') && f.language && RULE_LANGUAGES.has(f.language)) {
        if (findings.length < MAX_FINDINGS)
          findings.push(...scanSource(f.path, f.language, text, f.cls === 'test'));
        if (f.cls === 'source') for (const k of envReferences(text)) if (!used.has(k)) used.set(k, f.path);
      }
    }
    const env = undocumentedEnvFinding(used, documented, examples.sort());
    if (env) findings.push(env);
  }

  // Vulnerable dependencies (all packages of the repository, direct and transitive).
  let vulnerabilityCheck: Coverage['vulnerabilityCheck'] = opts.vulnDbDisabled ? 'disabled' : 'skipped';
  if (opts.deep && opts.vulns) {
    const folders = [...new Set(inventory.packages.map((p) => p.folder))].slice(0, 30);
    const deps = await installedDependencies(ws, folders.length ? folders : ['']);
    if (deps.length === 0) vulnerabilityCheck = 'no-lockfile-versions';
    else {
      try {
        const found = await opts.vulns.advisories(deps);
        for (const [dep, adv] of found) if (adv.length) findings.push(vulnerabilityFinding(dep, adv));
        vulnerabilityCheck = 'checked';
      } catch {
        vulnerabilityCheck = 'failed';
      }
    }
  }

  // Coverage: what was actually read and scanned, never more.
  const sourceFiles = inventory.files.filter((f) => f.cls === 'source' || f.cls === 'test');
  const analyzed = sourceFiles.filter((f) => contents.has(f.path)).length;
  const unsupported = [
    ...new Set(
      sourceFiles
        .map((f) => f.language!)
        .filter(
          (l) =>
            l &&
            !RULE_LANGUAGES.has(l) &&
            !['HTML', 'CSS', 'SCSS', 'Less', 'SQL', 'Shell', 'PowerShell'].includes(l),
        ),
    ),
  ].sort();
  if (!opts.deep && sourceFiles.length) notAnalyzed.set('deep analysis turned off', sourceFiles.length);
  if (inventory.truncated)
    notAnalyzed.set(
      inventory.truncated.reason,
      inventory.excluded.find((e) => e.reason === 'limit')?.count ?? 0,
    );
  const coverage: Coverage = {
    filesSeen: inventory.totals.files,
    sourceFiles: sourceFiles.length,
    sourceFilesAnalyzed: analyzed,
    percent: sourceFiles.length ? Math.floor((analyzed / sourceFiles.length) * 100) : 100,
    notAnalyzed: [...notAnalyzed.entries()].map(([reason, count]) => ({ reason, count })),
    unsupportedLanguages: unsupported,
    notExecuted: inventory.packageManagers
      .filter((p) => !opts.executable.has(p.name))
      .map((p) => `${p.name} (${p.evidence})`),
    vulnerabilityCheck,
    durationMs: opts.now() - started,
  };

  const unique = new Map<string, Finding>();
  for (const f of findings)
    if (!unique.has(f.fingerprint)) unique.set(f.fingerprint, withRepairability(f, graph));
  const sorted = [...unique.values()]
    .sort(
      (a, b) =>
        SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.fingerprint.localeCompare(b.fingerprint),
    )
    .slice(0, MAX_FINDINGS);

  const { files: _files, ...inventorySummary } = inventory;
  const severity = { critical: 0, high: 0, medium: 0, low: 0, info: 0 } as IntelSummary['severity'];
  for (const f of sorted) severity[f.severity]++;
  const summary: IntelSummary = {
    languages: inventory.languages,
    frameworks: inventory.frameworks,
    packageManagers: inventory.packageManagers,
    monorepoTools: inventory.monorepoTools,
    packages: inventory.packages.length,
    filesScanned: analyzed,
    coverage,
    architecture: {
      nodes: graph?.architecture.nodes ?? 0,
      edges: graph?.architecture.edges ?? 0,
      entryPoints: graph?.architecture.entryPoints.slice(0, 20) ?? [],
      modules: graph?.architecture.modules.length ?? 0,
      cycles: graph?.architecture.cycles.length ?? 0,
      routes: graph?.architecture.routes.length ?? 0,
      models: graph?.architecture.models.length ?? 0,
    },
    severity,
  };
  return {
    intel: {
      inventory: inventorySummary,
      architecture: graph?.architecture ?? null,
      coverage,
      findings: sorted,
      plan: null,
      summary,
    },
    inventory,
    graph,
    symbols: symbolFiles,
  };
}

/** One-paragraph repository summary for the developer agent (bounded, no secrets: only names and counts). */
export function repositorySummary(intel: RepositoryIntel): string {
  const s = intel.summary;
  const parts = [
    `Languages: ${
      s.languages
        .slice(0, 6)
        .map((l) => `${l.language} (${l.files})`)
        .join(', ') || 'none detected'
    }.`,
    s.frameworks.length
      ? `Frameworks/tools: ${s.frameworks
          .map((f) => f.name)
          .slice(0, 12)
          .join(', ')}.`
      : '',
    s.packageManagers.length ? `Package managers: ${s.packageManagers.map((p) => p.name).join(', ')}.` : '',
    s.monorepoTools.length
      ? `Monorepo: ${s.monorepoTools.map((m) => m.name).join(', ')} (${s.packages} packages).`
      : '',
    intel.architecture
      ? `Modules: ${intel.architecture.modules
          .slice(0, 12)
          .map((m) => `${m.name} [${m.role}]`)
          .join('; ')}.`
      : '',
    intel.architecture?.entryPoints.length
      ? `Entry points: ${intel.architecture.entryPoints.slice(0, 10).join(', ')}.`
      : '',
  ];
  return parts.filter(Boolean).join(' ').slice(0, 3000);
}
