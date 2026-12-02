import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { exposureTargets, exposureVerdict, isValidTarget, METADATA_TARGET } from '@/sandbox/network-exposure';

describe('exposureTargets', () => {
  it('maps a loopback database to the addresses a bridge container reaches the host by', () => {
    const t = exposureTargets('postgresql://reporevive:reporevive@127.0.0.1:55432/reporevive?schema=public');
    expect(t).toEqual(
      expect.arrayContaining([
        'host.docker.internal:55432',
        'gateway.docker.internal:55432',
        '172.17.0.1:55432',
        METADATA_TARGET,
      ]),
    );
    expect(exposureTargets('postgresql://u:p@localhost/db')).toContain('host.docker.internal:5432');
  });
  it('probes a remote database host directly and never leaks credentials into targets', () => {
    const t = exposureTargets('postgresql://admin:s3cret@db.internal.example:6543/app');
    expect(t).toContain('db.internal.example:6543');
    expect(t.join(' ')).not.toMatch(/admin|s3cret/);
  });
  it('only produces validated host:port targets', () => {
    expect(isValidTarget('host.docker.internal:5432')).toBe(true);
    expect(isValidTarget('169.254.169.254:80')).toBe(true);
    for (const bad of ['a;rm -rf /:1', 'x:0', 'x:70000', '-x:1', 'x', '$(id):1', 'a b:1'])
      expect(isValidTarget(bad)).toBe(false);
  });
});

describe('exposureVerdict', () => {
  it('refuses when anything answers, unless the operator accepted the risk', () => {
    const open = { 'host.docker.internal:55432': true, [METADATA_TARGET]: false };
    expect(exposureVerdict(open, false)).toMatchObject({
      ok: false,
      exposed: ['host.docker.internal:55432'],
    });
    expect(exposureVerdict(open, false).message).toMatch(/SANDBOX_ALLOW_EXPOSED_SERVICES/);
    expect(exposureVerdict(open, true)).toMatchObject({ ok: true, exposed: ['host.docker.internal:55432'] });
    expect(exposureVerdict({ [METADATA_TARGET]: false }, false)).toMatchObject({ ok: true, exposed: [] });
  });
  it('P: ok is false exactly when some target is reachable and the risk was not accepted', () => {
    fc.assert(
      fc.property(
        fc.dictionary(fc.string({ minLength: 1, maxLength: 12 }), fc.boolean()),
        fc.boolean(),
        (r, allow) => {
          const anyOpen = Object.values(r).some(Boolean);
          expect(exposureVerdict(r, allow).ok).toBe(!anyOpen || allow);
        },
      ),
    );
  });
});
