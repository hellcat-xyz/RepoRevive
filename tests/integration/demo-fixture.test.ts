import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MemoryEventSink } from '@/engine/core/ports';
import { ResurrectionPipeline } from '@/engine/pipeline';
import { DockerSandbox } from '@/sandbox/docker-sandbox';
import { patchDownload } from '@/server/downloads';
import { FakeRegistry, MemoryReporter, readTree } from '../helpers/fake-world';

/**
 * Opt-in (`npm run test:docker`): the controlled demonstration fixture in `demo/peer-conflict-app`, run
 * through the real pipeline and the real DockerSandbox. The sandbox installs from the public npm registry
 * (install is the only step with network); build and test run with `--network none`.
 *
 * Nothing here is scripted: the baseline failure, the diagnosis, the repair and its verification all come from
 * real npm running in a locked-down container. Host-side registry lookups use an empty fake so the run does
 * not depend on host network; the strategy that fixes this fixture needs none.
 */
const FIXTURE = path.join(__dirname, '..', '..', 'demo', 'peer-conflict-app');

async function copyTree(from: string, to: string) {
  await fs.mkdir(to, { recursive: true });
  for (const e of await fs.readdir(from, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const s = path.join(from, e.name);
    const d = path.join(to, e.name);
    if (e.isDirectory()) await copyTree(s, d);
    else if (e.isFile()) await fs.copyFile(s, d);
  }
}

describe.runIf(process.env.REPOREVIVE_DOCKER_TESTS === '1')('demo fixture (real Docker)', () => {
  it(
    'peer-conflict-app: real ERESOLVE baseline, .npmrc repair verified in the sandbox, patch applies',
    async () => {
      const jobDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rr-demo-'));
      const repoDir = path.join(jobDir, 'repo');
      await copyTree(FIXTURE, repoDir);
      const original = await readTree(repoDir);
      const sink = new MemoryEventSink();
      const sandbox = new DockerSandbox({ jobId: 'itest-demo', memory: '1g', cpus: '2', pidsLimit: 256 });
      try {
        const outcome = await new ResurrectionPipeline(
          { sandbox, registry: new FakeRegistry({}), llm: null, sink, reporter: new MemoryReporter() },
          {
            maxAttempts: 4,
            jobTimeoutMs: 20 * 60_000,
            cloneTimeoutMs: 60_000,
            timeouts: { install: 300_000, build: 120_000, test: 120_000 },
            networkForBuild: false,
          },
        ).run({
          jobId: 'itest-demo',
          repo: {
            owner: 'reporevive',
            name: 'peer-conflict-app',
            url: 'https://github.com/reporevive/peer-conflict-app',
          },
          jobDir,
          preCloned: { commitSha: 'd'.repeat(40), commitDate: '2021-06-01T00:00:00Z' },
        });

        const r = outcome.report;
        // 1-2. Inspection and detection.
        expect(r.ecosystem).toBe('npm');
        expect(r.runtime.baseline).toBe('node:22');
        // 3. Genuine baseline failure from real npm.
        expect(r.verification.baseline?.steps.install.status).toBe('failed');
        expect(r.verification.baseline?.steps.install.logTail).toMatch(/ERESOLVE/);
        expect(r.verification.baseline?.steps.test.skipReason).toBe('blocked');
        // 4. Root cause with evidence.
        const cause = r.rootCauses.find((c) => c.kind === 'peer-conflict');
        expect(cause?.resolved).toBe(true);
        expect(cause?.evidence).toMatch(/react/);
        // 5-6. The repair, verified at runtime (not static, not a suggestion).
        const kept = outcome.attempts.filter((a) => a.status === 'VERIFIED');
        expect(kept.map((a) => a.strategyId)).toEqual(['npmrc-legacy-peer-deps']);
        expect(kept[0]!.verification?.steps.install.status).toBe('passed');
        expect(r.verification.final?.steps).toMatchObject({
          install: { status: 'passed' },
          build: { status: 'passed' },
          test: { status: 'passed' },
        });
        expect(outcome.health).toBe('REVIVED');
        expect(r.coverage?.level).toBe('full');
        // 7. Report and patch: one added file, and the downloaded patch applies to the pristine fixture.
        expect(r.modifiedFiles).toEqual([{ path: '.npmrc', status: 'added', additions: 1, deletions: 0 }]);
        const download = patchDownload({
          owner: 'reporevive',
          name: 'peer-conflict-app',
          commitSha: 'd'.repeat(40),
          patch: outcome.patch,
        })!;
        const check = await fs.mkdtemp(path.join(os.tmpdir(), 'rr-demo-apply-'));
        try {
          for (const [rel, content] of Object.entries(original)) {
            await fs.mkdir(path.dirname(path.join(check, rel)), { recursive: true });
            await fs.writeFile(path.join(check, rel), content);
          }
          await fs.writeFile(path.join(check, 'fix.patch'), download.body);
          const git = (...a: string[]) =>
            execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...a], { cwd: check, stdio: 'pipe' });
          git('init', '-q');
          git('apply', '--check', 'fix.patch');
          git('apply', 'fix.patch');
          expect(await fs.readFile(path.join(check, '.npmrc'), 'utf8')).toMatch(/^legacy-peer-deps=true$/m);
        } finally {
          await fs.rm(check, { recursive: true, force: true });
        }
      } finally {
        await sandbox.reap();
        await sandbox.removeDir(jobDir);
      }
    },
    30 * 60_000,
  );
});
