import { describe, expect, it } from 'vitest';
import { Workspace } from '@/engine/core/workspace';
import { bumpedRange } from '@/engine/ecosystems/npm/security-strategies';
import { bumpRequirement } from '@/engine/ecosystems/python/security-strategies';
import {
  parseGoMod,
  parsePackageLock,
  parsePnpmLock,
  parsePom,
  parseRequirements,
  parseYarnLock,
} from '@/engine/intel/lockfiles';
import { OsvVulnerabilityDatabase } from '@/engine/intel/osv-http';
import { compareVersions, minimalFix, VulnerabilityLookup } from '@/engine/intel/vulns';
import { advisory, FakeVulnDb, makeRepo } from '../helpers/fake-world';

describe('lockfile parsers', () => {
  it('reads npm lockfile v3 and v1 with direct flags', () => {
    const v3 = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { lodash: '^4.17.0' } },
        'node_modules/lodash': { version: '4.17.15' },
        'node_modules/a/node_modules/minimist': { version: '0.0.8' },
        'node_modules/local': { link: true },
      },
    });
    const deps = parsePackageLock(v3, new Set(['lodash']), '', 'package-lock.json');
    expect(deps.map((d) => `${d.name}@${d.version}:${d.direct}`)).toEqual([
      'lodash@4.17.15:true',
      'minimist@0.0.8:false',
    ]);
    const v1 = JSON.stringify({
      dependencies: { a: { version: '1.0.0', dependencies: { b: { version: '2.0.0' } } } },
    });
    expect(parsePackageLock(v1, new Set(['a']), '', 'x').map((d) => d.name)).toEqual(['a', 'b']);
  });

  it('reads yarn v1, pnpm, requirements pins, go.mod and literal Maven versions', () => {
    const yarn =
      '# yarn lockfile v1\n\n"@babel/core@^7.0.0", "@babel/core@^7.1.0":\n  version "7.1.2"\n\nlodash@^4.0.0:\n  version "4.17.11"\n';
    expect(
      parseYarnLock(yarn, new Set(['lodash']), '', 'yarn.lock').map((d) => `${d.name}@${d.version}`),
    ).toEqual(['@babel/core@7.1.2', 'lodash@4.17.11']);
    const pnpm =
      'lockfileVersion: 5.4\npackages:\n  /lodash/4.17.20:\n    resolution: {}\n  /@types/node@18.0.0(typescript@5.0.0):\n    resolution: {}\n';
    expect(parsePnpmLock(pnpm, new Set(), '', 'p').map((d) => `${d.name}@${d.version}`)).toEqual([
      '@types/node@18.0.0',
    ]);
    expect(
      parseRequirements(
        'Django==2.2.1  # pinned\nrequests>=2\nflask[async]==1.0\n-e .\n',
        '',
        'requirements.txt',
      ).map((d) => `${d.name}@${d.version}`),
    ).toEqual(['Django@2.2.1', 'flask@1.0']);
    expect(
      parseGoMod(
        'module m\nrequire (\n  github.com/gin-gonic/gin v1.6.0\n  golang.org/x/text v0.3.0 // indirect\n)\n',
        '',
        'go.mod',
      ).map((d) => `${d.name}@${d.version}:${d.direct}`),
    ).toEqual(['github.com/gin-gonic/gin@1.6.0:true', 'golang.org/x/text@0.3.0:false']);
    expect(
      parsePom(
        '<dependency><groupId>org.x</groupId><artifactId>y</artifactId><version>1.2</version></dependency><dependency><groupId>a</groupId><artifactId>b</artifactId><version>${v}</version></dependency>',
        '',
        'pom.xml',
      ).map((d) => d.name),
    ).toEqual(['org.x:y']);
  });
});

describe('version math', () => {
  it('compares semver and loose versions', () => {
    expect(compareVersions('npm', '4.17.21', '4.17.3')).toBeGreaterThan(0);
    expect(compareVersions('PyPI', '2.2.10', '2.2.9')).toBeGreaterThan(0);
    expect(compareVersions('PyPI', '1.0rc1', '1.0')).toBeLessThan(0);
  });

  it('picks the smallest version fixing every advisory, preferring the installed major line', () => {
    expect(minimalFix('npm', '4.17.15', [{ fixed: ['4.17.19'] }, { fixed: ['4.17.21'] }])).toEqual({
      version: '4.17.21',
      sameMajor: true,
    });
    expect(minimalFix('npm', '3.10.1', [{ fixed: ['4.17.21', '3.10.2'] }])).toEqual({
      version: '3.10.2',
      sameMajor: true,
    });
    expect(minimalFix('npm', '3.10.1', [{ fixed: ['4.17.21'] }])).toEqual({
      version: '4.17.21',
      sameMajor: false,
    });
    expect(minimalFix('npm', '0.3.1', [{ fixed: ['0.4.0'] }])).toEqual({
      version: '0.4.0',
      sameMajor: false,
    });
    expect(minimalFix('npm', '1.0.0', [{ fixed: [] }])).toBeNull();
  });

  it('keeps the author range style and rewrites only the matching pin', () => {
    expect(bumpedRange('^4.17.0', '4.17.21')).toBe('^4.17.21');
    expect(bumpedRange('~4.17.0', '4.17.21')).toBe('~4.17.21');
    expect(bumpedRange('4.17.15', '4.17.21')).toBe('4.17.21');
    expect(bumpRequirement('requests==2.19.0\nflask==1.0\n', 'requests', '2.19.0', '2.20.0')).toBe(
      'requests==2.20.0\nflask==1.0\n',
    );
    expect(bumpRequirement('requests==2.18.0\n', 'requests', '2.19.0', '2.20.0')).toBeNull();
  });
});

describe('OSV client', () => {
  it('sends only ecosystem/name/version, skips invalid names, and maps advisories', async () => {
    const calls: { url: string; body?: string }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body as string | undefined });
      if (url.endsWith('/querybatch'))
        return new Response(JSON.stringify({ results: [{ vulns: [{ id: 'GHSA-1' }] }] }), { status: 200 });
      return new Response(
        JSON.stringify({
          id: 'GHSA-1',
          summary: 'Prototype pollution',
          database_specific: { severity: 'HIGH' },
          affected: [
            {
              package: { name: 'lodash', ecosystem: 'npm' },
              ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.21' }] }],
            },
          ],
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const db = new OsvVulnerabilityDatabase({ fetchImpl });
    const res = await db.query([
      { ecosystem: 'npm', name: 'lodash', version: '4.17.15' },
      { ecosystem: 'npm', name: 'bad name; rm -rf', version: '1.0.0' },
    ]);
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      queries: [{ package: { name: 'lodash', ecosystem: 'npm' }, version: '4.17.15' }],
    });
    expect(res[0]).toEqual([expect.objectContaining({ id: 'GHSA-1', severity: 'high', fixed: ['4.17.21'] })]);
    expect(res[1]).toEqual([]);
  });

  it('rejects (never returns "no vulnerabilities") when the service fails', async () => {
    const db = new OsvVulnerabilityDatabase({
      fetchImpl: (async () => new Response('nope', { status: 503 })) as unknown as typeof fetch,
    });
    await expect(db.query([{ ecosystem: 'npm', name: 'a', version: '1.0.0' }])).rejects.toThrow(/503/);
  });
});

describe('VulnerabilityLookup', () => {
  it('re-reads lockfiles, caches answers, and keeps the last issues when the database fails', async () => {
    const repo = await makeRepo({
      'package.json': '{"dependencies":{"lodash":"^4.17.0"}}',
      'package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/lodash': { version: '4.17.15' } },
      }),
    });
    try {
      const ws = await Workspace.open(repo.repoDir);
      const db = new FakeVulnDb({ 'npm:lodash@4.17.15': [advisory('GHSA-1', ['4.17.21'])] });
      const lookup = new VulnerabilityLookup(db);
      const first = await lookup.issuesFor(ws, '', 'npm');
      expect(first.map((i) => i.fingerprint)).toEqual(['vulnerable-dependency:npm:lodash']);
      expect(first[0]!.data).toMatchObject({ fixed: '4.17.21', sameMajor: 'true' });
      await lookup.issuesFor(ws, '', 'npm');
      expect(db.queries).toHaveLength(1);
      // After a bump, an unreachable database must not make the issue disappear.
      await ws.applyEdits([
        {
          path: 'package-lock.json',
          content: JSON.stringify({
            lockfileVersion: 3,
            packages: { 'node_modules/lodash': { version: '4.17.21' } },
          }),
        },
      ]);
      db.fail = true;
      expect((await lookup.issuesFor(ws, '', 'npm')).map((i) => i.fingerprint)).toEqual([
        'vulnerable-dependency:npm:lodash',
      ]);
      expect(lookup.failed).toBe(true);
      db.fail = false;
      expect(await lookup.issuesFor(ws, '', 'npm')).toEqual([]);
      expect(await lookup.issuesFor(ws, '', 'PyPI')).toEqual([]);
    } finally {
      await repo.cleanup();
    }
  });
});
