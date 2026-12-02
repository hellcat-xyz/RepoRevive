import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Issue } from '@/engine/core/types';
import { findCycles } from '@/engine/intel/graph';
import { buildRepairPlan, planRank } from '@/engine/intel/plan';
import { redactSecrets } from '@/engine/intel/secrets';
import type { Finding } from '@/engine/intel/types';
import { compareVersions, minimalFix } from '@/engine/intel/vulns';

const node = fc.constantFrom('a', 'b', 'c', 'd', 'e', 'f');
const graphArb = fc.array(fc.tuple(node, node), { maxLength: 20 }).map((pairs) => {
  const m = new Map<string, Set<string>>();
  for (const n of ['a', 'b', 'c', 'd', 'e', 'f']) m.set(n, new Set());
  for (const [x, y] of pairs) m.get(x)!.add(y);
  return m;
});

function reachable(g: Map<string, Set<string>>, from: string, to: string): boolean {
  const seen = new Set<string>();
  const stack = [...(g.get(from) ?? [])];
  while (stack.length) {
    const v = stack.pop()!;
    if (v === to) return true;
    if (seen.has(v)) continue;
    seen.add(v);
    stack.push(...(g.get(v) ?? []));
  }
  return false;
}

describe('properties: architecture', () => {
  it('every reported cycle is strongly connected, and every node on a cycle is reported', () => {
    fc.assert(
      fc.property(graphArb, (g) => {
        const cycles = findCycles(g);
        for (const c of cycles)
          for (const x of c) for (const y of c) if (x !== y) expect(reachable(g, x, y)).toBe(true);
        for (const n of g.keys())
          if (reachable(g, n, n)) expect(cycles.some((c) => c.includes(n))).toBe(true);
        // Components are disjoint.
        const all = cycles.flat();
        expect(new Set(all).size).toBe(all.length);
      }),
    );
  });
});

describe('properties: redaction', () => {
  it('a generated GitHub/AWS token never survives redaction, whatever surrounds it', () => {
    const alnum = fc.string({
      unit: fc.constantFrom(...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'.split('')),
      minLength: 36,
      maxLength: 40,
    });
    const upper = fc.string({
      unit: fc.constantFrom(...'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.split('')),
      minLength: 16,
      maxLength: 16,
    });
    fc.assert(
      fc.property(
        fc.string({ maxLength: 30 }),
        alnum,
        upper,
        fc.string({ maxLength: 30 }),
        (pre, gh, aws, post) => {
          const token = `ghp_${gh}`;
          const key = `AKIA${aws}`;
          const out = redactSecrets(`${pre} ${token} ${post} ${key}`);
          expect(out).not.toContain(token);
          expect(out).not.toContain(key);
        },
      ),
    );
  });
});

const issueArb: fc.Arbitrary<Issue> = fc.record({
  kind: fc.constantFrom(
    'peer-conflict',
    'test-failure',
    'build-failure',
    'vulnerable-dependency',
    'unknown',
  ) as fc.Arbitrary<Issue['kind']>,
  fingerprint: fc.string({ minLength: 1, maxLength: 6 }),
  step: fc.constantFrom('install', 'build', 'test', 'static') as fc.Arbitrary<Issue['step']>,
  severity: fc.constantFrom('critical', 'error', 'warning', 'info') as fc.Arbitrary<Issue['severity']>,
  title: fc.string({ maxLength: 10 }),
  evidence: fc.constant(''),
});
const findingArb: fc.Arbitrary<Finding> = fc.record({
  fingerprint: fc.string({ minLength: 1, maxLength: 8 }),
  rule: fc.constantFrom(
    'security/eval',
    'secret/github-token',
    'bug/bare-except',
    'architecture/unreferenced-files',
  ),
  category: fc.constantFrom('security', 'secret', 'bug', 'architecture') as fc.Arbitrary<Finding['category']>,
  severity: fc.constantFrom('critical', 'high', 'medium', 'low', 'info') as fc.Arbitrary<Finding['severity']>,
  confidence: fc.constantFrom('high', 'medium', 'low') as fc.Arbitrary<Finding['confidence']>,
  title: fc.string({ maxLength: 10 }),
  file: fc.constantFrom('a.js', 'b.py'),
  evidence: fc.constant(''),
  rootCause: fc.constant(''),
  suggestedRepair: fc.constant(''),
  autoRepairSafe: fc.boolean(),
  source: fc.constant('static-analysis') as fc.Arbitrary<Finding['source']>,
  status: fc.constant('open') as fc.Arbitrary<Finding['status']>,
});

describe('properties: planner', () => {
  it('is deterministic, covers every issue and finding once, and never auto-repairs security or secrets', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({ project: fc.constantFrom('', 'web'), issue: issueArb, automatable: fc.boolean() }),
          { maxLength: 12 },
        ),
        fc.uniqueArray(findingArb, { selector: (f) => f.fingerprint, maxLength: 12 }),
        (issues, findings) => {
          const a = buildRepairPlan({ issues, findings });
          expect(buildRepairPlan({ issues, findings })).toEqual(a);
          const keys = new Set(issues.map((i) => `${i.project}\0${i.issue.fingerprint}`));
          const issueItems = a.items.filter(
            (i) => !findings.some((f) => i.fingerprints.includes(f.fingerprint) && i.category === f.rule),
          );
          expect(issueItems.length).toBeGreaterThanOrEqual(keys.size);
          for (const f of findings)
            expect(
              a.items.filter((i) => i.fingerprints.includes(f.fingerprint) && i.category === f.rule),
            ).toHaveLength(1);
          for (const i of a.items) {
            if (i.category.startsWith('security/') || i.category.startsWith('secret/'))
              expect(i.action).not.toBe('auto-repair');
            for (const d of i.dependsOn)
              expect(a.items.findIndex((x) => x.id === d)).toBeLessThan(a.items.indexOf(i));
          }
          // Issue items follow the repair-loop order within each project. Issues sharing a project and fingerprint
          // collapse into one item that keeps the most urgent occurrence, so an item ranks as its best duplicate.
          for (const p of ['', 'web']) {
            const ranks = a.items
              .filter((i) =>
                issues.some(
                  (x) =>
                    x.project === p &&
                    i.project === p &&
                    i.fingerprints[0] === x.issue.fingerprint &&
                    i.category === x.issue.kind,
                ),
              )
              .map((i) =>
                Math.min(
                  ...issues
                    .filter((x) => x.project === p && x.issue.fingerprint === i.fingerprints[0])
                    .map((x) => planRank(x.issue)),
                ),
              );
            expect([...ranks].sort((m, n) => m - n)).toEqual(ranks);
          }
        },
      ),
      {
        // CI counterexample (seed 1191356955): one fingerprint seen twice, the later occurrence more urgent.
        examples: [
          [
            [
              {
                project: '',
                issue: {
                  kind: 'peer-conflict',
                  fingerprint: '7',
                  step: 'install',
                  severity: 'info',
                  title: '',
                  evidence: '',
                },
                automatable: false,
              },
              {
                project: '',
                issue: {
                  kind: 'peer-conflict',
                  fingerprint: '7',
                  step: 'install',
                  severity: 'critical',
                  title: '',
                  evidence: '',
                },
                automatable: false,
              },
            ],
            [],
          ],
        ],
      },
    );
  });
});

describe('properties: minimal fix', () => {
  const ver = fc.tuple(fc.nat(5), fc.nat(9), fc.nat(9)).map(([a, b, c]) => `${a}.${b}.${c}`);
  it('the chosen version is above the installed one and at or above a fix of every advisory', () => {
    fc.assert(
      fc.property(
        ver,
        fc.array(fc.array(ver, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 4 }),
        (installed, fixes) => {
          const res = minimalFix(
            'npm',
            installed,
            fixes.map((fixed) => ({ fixed })),
          );
          const solvable = fixes.every((f) => f.some((v) => compareVersions('npm', v, installed) > 0));
          expect(res !== null).toBe(solvable);
          if (!res) return;
          expect(compareVersions('npm', res.version, installed)).toBeGreaterThan(0);
          for (const f of fixes)
            expect(
              f.some(
                (v) =>
                  compareVersions('npm', v, installed) > 0 && compareVersions('npm', v, res.version) <= 0,
              ),
            ).toBe(true);
        },
      ),
    );
  });
});
