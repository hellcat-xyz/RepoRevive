import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { CheckResult, CheckStatus } from '@/engine/core/types';
import { compareChecks } from '@/engine/core/verification';
import { checkRegressions, probePaths } from '@/engine/extra-verification';
import type { Architecture } from '@/engine/intel/types';
import { parseProbe, PROBE_PATH_RE, probeCommand } from '@/engine/runtime-probe';

const STATUSES: CheckStatus[] = [
  'passed',
  'failed',
  'timeout',
  'skipped',
  'blocked',
  'not-applicable',
  'not-verified',
];
const check = (id: string, status: CheckStatus): CheckResult => ({
  id,
  label: id,
  status,
  durationMs: 0,
  logTail: '',
});

describe('compareChecks', () => {
  it('property: regression iff passed at baseline and anything but passed at the end (missing counts as not passed)', () => {
    const status = fc.option(fc.constantFrom(...STATUSES), { nil: undefined });
    fc.assert(
      fc.property(status, status, (b, f) => {
        const [c] = compareChecks(b ? [check('lint', b)] : [], f ? [check('lint', f)] : []);
        if (!b && !f) return c === undefined;
        return (
          c!.regression === (b === 'passed' && f !== 'passed') &&
          c!.improved === (b !== 'passed' && f === 'passed')
        );
      }),
    );
  });

  it('describes regressions per project in plain words', () => {
    const msgs = checkRegressions([
      {
        project: 'client',
        checks: compareChecks([check('typecheck', 'passed')], [check('typecheck', 'failed')]),
        runtimeProbe: null,
      },
    ]);
    expect(msgs).toEqual(["[client] typecheck passed before RepoRevive's changes and is now failed."]);
  });
});

describe('runtime probe command and parser', () => {
  it('refuses any start command outside the fixed templates', () => {
    for (const bad of ['rm -rf /', 'npm run start; curl evil', 'node index.js', 'npm run start && x'])
      expect(() => probeCommand(bad, 1000, [])).toThrow(/Refusing/);
    expect(probeCommand('npm run start', 1000, ['/a'])).toEqual(
      expect.arrayContaining(['sh', '-c', 'probe', '1000', '/a']),
    );
  });

  it('property: only safe static paths ever reach the probe argv', () => {
    fc.assert(
      fc.property(fc.array(fc.string(), { maxLength: 20 }), (paths) => {
        const argv = probeCommand('npm run start', 1000, paths);
        const passed = argv.slice(5);
        return passed.length <= 10 && passed.every((p) => PROBE_PATH_RE.test(p));
      }),
    );
  });

  it('parses up/down, server errors and timeouts', () => {
    expect(parseProbe('RR-PROBE {"up":false}', 2, false, 5).status).toBe('failed');
    expect(parseProbe('', 124, true, 5).status).toBe('timeout');
    const ok = parseProbe(
      'RR-PROBE {"up":true,"port":8080}\nRR-PROBE {"path":"/","status":404}\n--- application log (tail) ---\nhi',
      0,
      false,
      5,
    );
    expect(ok).toMatchObject({
      status: 'passed',
      port: 8080,
      endpoints: [{ path: '/', status: 404 }],
      logTail: 'hi',
    });
    expect(
      parseProbe('RR-PROBE {"up":true,"port":3000}\nRR-PROBE {"path":"/x","status":503}', 3, false, 5).status,
    ).toBe('failed');
    expect(parseProbe('RR-PROBE {"up":true,"port":3000}\nRR-PROBE {not json}', 0, false, 5).status).toBe(
      'passed',
    );
  });

  it('probes only static GET routes of the project folder', () => {
    const arch = {
      routes: [
        { method: 'GET', path: '/health', file: 'server/app.js', line: 1, framework: 'Express-style' },
        { method: 'GET', path: '/users/:id', file: 'server/app.js', line: 2, framework: 'Express-style' },
        { method: 'POST', path: '/login', file: 'server/app.js', line: 3, framework: 'Express-style' },
        { method: 'GET,POST', path: '/form', file: 'server/app.py', line: 4, framework: 'Flask' },
        { method: 'GET', path: '/other', file: 'client/x.js', line: 1, framework: 'Express-style' },
        { method: 'GET', path: '/../etc', file: 'server/a.js', line: 1, framework: 'Express-style' },
      ],
    } as unknown as Architecture;
    expect(probePaths(arch, 'server')).toEqual(['/', '/health', '/form']);
    expect(probePaths(null, '')).toEqual(['/']);
  });
});
