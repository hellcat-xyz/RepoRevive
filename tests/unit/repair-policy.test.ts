import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Issue, StepResult, VerificationResult } from '@/engine/core/types';
import { rewriteSpecifier } from '@/engine/ecosystems/npm/import-strategies';
import { assuranceOf, classifyFinding } from '@/engine/intel/repairability';
import { jsSymbols, matchesRoute, pySymbols } from '@/engine/intel/symbols';
import type { Finding, FindingCategory } from '@/engine/intel/types';
import { isTestPath, staticPolicyRefusal } from '@/engine/llm/llm-strategy';

const base: Finding = {
  fingerprint: 'x',
  rule: 'bug/broken-import',
  category: 'bug',
  severity: 'high',
  confidence: 'high',
  title: 't',
  evidence: 'e',
  rootCause: 'r',
  suggestedRepair: 's',
  autoRepairSafe: false,
  source: 'static-analysis',
  status: 'open',
};

describe('classifyFinding (repairability)', () => {
  it('sorts findings into automatic, AI-assisted and human classes', () => {
    expect(classifyFinding(base, { caseOnlyImportFix: true }).repairClass).toBe('A');
    expect(classifyFinding(base).repairClass).toBe('B');
    expect(classifyFinding({ ...base, confidence: 'low' }).repairClass).toBe('C');
    expect(
      classifyFinding({ ...base, rule: 'configuration/undocumented-env', category: 'configuration' }),
    ).toMatchObject({ repairClass: 'A', humanReview: false });
    expect(
      classifyFinding({
        ...base,
        rule: 'dependency/vulnerable',
        category: 'dependency',
        autoRepairSafe: true,
        source: 'osv',
      }),
    ).toMatchObject({ repairClass: 'A', assurance: 'confirmed' });
    expect(
      classifyFinding({ ...base, rule: 'dependency/vulnerable', category: 'dependency', source: 'osv' })
        .repairClass,
    ).toBe('C');
    const b = classifyFinding(base);
    expect(b.humanReview).toBe(true);
    expect(b.requiredVerification).toEqual(
      expect.arrayContaining(['new or changed test', 'independent AI review']),
    );
  });

  it('property: security and secret findings are never repaired automatically or by AI', () => {
    const cat = fc.constantFrom<FindingCategory>('security', 'secret');
    fc.assert(
      fc.property(
        cat,
        fc.constantFrom(...(['critical', 'high', 'medium', 'low', 'info'] as const)),
        fc.constantFrom(...(['high', 'medium', 'low'] as const)),
        fc.string(),
        fc.boolean(),
        (category, severity, confidence, rule, safe) => {
          const r = classifyFinding(
            { ...base, category, severity, confidence, rule, autoRepairSafe: safe },
            {
              caseOnlyImportFix: true,
            },
          );
          return r.repairClass === 'C' && r.humanReview;
        },
      ),
    );
  });

  it('property: low-confidence findings are never class A or B', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('bug/broken-import', 'bug/missing-export', 'bug/async-foreach', 'bug/other'),
        (rule) => classifyFinding({ ...base, rule, confidence: 'low' }).repairClass === 'C',
      ),
    );
  });

  it('assurance: request-controlled input makes a security pattern probable, otherwise potential', () => {
    const sec = { ...base, category: 'security' as const, rule: 'security/sql' };
    expect(assuranceOf({ ...sec, evidence: 'db.query("..." + req.query.id)' })).toBe('probable');
    expect(assuranceOf({ ...sec, evidence: 'db.query("..." + id)' })).toBe('potential');
    expect(assuranceOf({ ...base, severity: 'info' })).toBe('informational');
  });
});

const step = (
  s: StepResult['step'],
  status: StepResult['status'],
  skipReason?: StepResult['skipReason'],
): StepResult => ({
  step: s,
  status,
  skipReason,
  durationMs: 0,
  logTail: '',
});
const current = (test: StepResult): VerificationResult => ({
  runtime: 'node:20',
  steps: { install: step('install', 'passed'), build: step('build', 'passed'), test },
  issues: [],
  score: 100,
});
const issue = (data: Issue['data']): Issue => ({
  kind: 'broken-import',
  fingerprint: 'finding:x',
  step: 'static',
  severity: 'error',
  title: 'x',
  evidence: 'e',
  data,
});
const llm = { reviewEdits: async () => ({}) } as unknown as Parameters<typeof staticPolicyRefusal>[1]['llm'];

describe('staticPolicyRefusal (AI repair of static findings)', () => {
  const ok = current(step('test', 'passed'));
  it('allows only class B with a passing test suite and an independent reviewer', () => {
    expect(
      staticPolicyRefusal(issue({ repairClass: 'B', rule: 'bug/missing-export' }), { llm, current: ok }),
    ).toBeNull();
    expect(
      staticPolicyRefusal(issue({ repairClass: 'A', rule: 'bug/broken-import' }), { llm, current: ok }),
    ).toMatch(/class-B/);
    expect(
      staticPolicyRefusal(issue({ repairClass: 'B', rule: 'security/sql' }), { llm, current: ok }),
    ).toMatch(/human/);
    expect(
      staticPolicyRefusal(issue({ repairClass: 'B', rule: 'bug/x' }), {
        llm,
        current: current(step('test', 'skipped', 'no-test-suite')),
      }),
    ).toMatch(/no test suite/);
    expect(
      staticPolicyRefusal(issue({ repairClass: 'B', rule: 'bug/x' }), {
        llm,
        current: current(step('test', 'failed')),
      }),
    ).toMatch(/must pass first/);
    expect(
      staticPolicyRefusal(issue({ repairClass: 'B', rule: 'bug/x' }), {
        llm: {} as typeof llm,
        current: ok,
      }),
    ).toMatch(/reviewer/);
  });

  it('recognises test files across ecosystems', () => {
    for (const p of [
      'tests/a.js',
      'src/a.test.ts',
      'pkg/x_test.go',
      'test_mod.py',
      'src/FooTest.java',
      '__tests__/b.jsx',
    ])
      expect(isTestPath(p)).toBe(true);
    for (const p of ['src/index.ts', 'contest.js', 'latest/a.md']) expect(isTestPath(p)).toBe(false);
  });
});

describe('rewriteSpecifier (letter-case import fix)', () => {
  it('rewrites module specifiers only', () => {
    const src =
      "import a from './Utils';\nconst b = require('./Utils');\nconst s = './Utils';\nexport * from \"./Utils\";\n";
    expect(rewriteSpecifier(src, './Utils', './utils')).toBe(
      "import a from './utils';\nconst b = require('./utils');\nconst s = './Utils';\nexport * from \"./utils\";\n",
    );
    expect(rewriteSpecifier('const x = 1;', './Utils', './utils')).toBeNull();
  });

  it('property: is a fixed point after one application and never touches non-specifier text', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z ;=\n]{0,40}$/), (filler) => {
        const src = `${filler}\nimport x from './A';\n${filler}`;
        const once = rewriteSpecifier(src, './A', './a')!;
        return (
          once === `${filler}\nimport x from './a';\n${filler}` &&
          rewriteSpecifier(once, './A', './a') === null
        );
      }),
    );
  });
});

describe('symbols (TypeScript AST)', () => {
  it('extracts exports, functions, effects, fetches and prisma models', () => {
    const s = jsSymbols(
      'src/api.ts',
      [
        "import { readFile } from 'node:fs/promises';",
        "import { helper, other } from './util';",
        'export interface Opts { a: number }',
        'export async function load(id: string, opts?: Opts) {',
        "  const r = await fetch('/api/users');",
        '  await prisma.user.findMany();',
        '  if (!process.env.KEY) throw new Error("missing");',
        '  return readFile(id);',
        '}',
        'export class Repo { save(x: number) { console.log(x); } }',
        'export const twice = (n: number) => n * 2;',
      ].join('\n'),
    );
    expect(s.exports.sort()).toEqual(['Opts', 'Repo', 'load', 'twice']);
    expect(s.namedImports.find((i) => i.spec === './util')!.names).toEqual(['helper', 'other']);
    const load = s.functions.find((f) => f.name === 'load')!;
    expect(load).toMatchObject({ async: true, exported: true, throws: true, params: ['id', 'opts'] });
    expect(load.effects).toEqual(['database', 'env', 'filesystem', 'network']);
    expect(s.functions.find((f) => f.name === 'Repo.save')!.effects).toEqual(['logging']);
    expect(s.fetches).toEqual([{ url: '/api/users', dynamic: false, line: 5 }]);
    expect(s.prismaModels.map((m) => m.model)).toEqual(['user']);
    expect(s.cjs).toBe(false);
    expect(jsSymbols('a.js', 'module.exports = {}').cjs).toBe(true);
    expect(jsSymbols('a.ts', "export * from './b'").star).toBe(true);
  });

  it('reads Python def/class signatures with the line scanner and says so', () => {
    const f = pySymbols(
      'm.py',
      'class A:\n    def run(self, x, y=1):\n        pass\n\nasync def _hidden(a):\n    pass\n',
    );
    expect(f.map((x) => [x.name, x.kind, x.exported, x.async])).toEqual([
      ['A', 'class', true, false],
      ['A.run', 'method', true, false],
      ['_hidden', 'function', false, true],
    ]);
    expect(f[1]!.params).toEqual(['x', 'y']);
    expect(f.every((x) => x.parser === 'line-scanner')).toBe(true);
  });

  it('matches fetch URLs against Next.js routes, including dynamic segments', () => {
    const routes = ['/api/users', '/api/users/[id]', '/api/files/[...path]'];
    expect(matchesRoute('/api/users', false, routes)).toBe(true);
    expect(matchesRoute('/api/users/42?x=1', false, routes)).toBe(true);
    expect(matchesRoute('/api/files/a/b/c', false, routes)).toBe(true);
    expect(matchesRoute('/api/user', false, routes)).toBe(false);
    expect(matchesRoute('/api/posts', false, routes)).toBe(false);
  });
});
