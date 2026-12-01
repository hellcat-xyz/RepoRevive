import { describe, expect, it } from 'vitest';
import { MemoryEventSink } from '@/engine/core/ports';
import { ResurrectionPipeline, type PipelineConfig } from '@/engine/pipeline';
import { buildPrBody } from '@/engine/publish/body';
import { reportToMarkdown } from '@/engine/report';
import {
  advisory,
  fakeClock,
  FakeRegistry,
  FakeSandbox,
  FakeVulnDb,
  makeRepo,
  MemoryReporter,
  simplePackument,
  type World,
} from '../helpers/fake-world';

const CONFIG: PipelineConfig = {
  maxAttempts: 10,
  jobTimeoutMs: 60 * 60_000,
  cloneTimeoutMs: 60_000,
  timeouts: { install: 60_000, build: 60_000, test: 60_000 },
  networkForBuild: false,
};

const lock = (version: string) =>
  JSON.stringify(
    {
      name: 'app',
      lockfileVersion: 3,
      packages: { '': { dependencies: { lodash: '^4.17.0' } }, 'node_modules/lodash': { version } },
    },
    null,
    2,
  ) + '\n';

const manifest = (scripts: Record<string, string>) =>
  JSON.stringify({ name: 'app', version: '1.0.0', scripts, dependencies: { lodash: '^4.17.0' } }, null, 2) +
  '\n';

const FILES = (scripts: Record<string, string>) => ({
  'package.json': manifest(scripts),
  'package-lock.json': lock('4.17.15'),
  'index.js':
    "const express = require('express');\nconst app = express();\napp.get('/health', (req, res) => res.send('ok'));\napp.get('/users/:id', (req, res) => res.send('u'));\napp.post('/login', (req, res) => res.send('x'));\napp.listen(3000);\n",
  'test.js': "require('./index');\n",
});

const REGISTRY = new FakeRegistry({
  lodash: simplePackument('lodash', [
    ['4.17.15', '2019-07-19T00:00:00Z'],
    ['4.17.21', '2021-02-20T00:00:00Z'],
  ]),
});
const VULN_DB = () =>
  new FakeVulnDb({ 'npm:lodash@4.17.15': [advisory('GHSA-p6mc-m468-83gw', ['4.17.21'], 'high')] });

function world(over: (v: Parameters<World>[0]) => ReturnType<World> | null): World {
  return (v) => {
    const r = over(v);
    if (r) return r;
    if (v.label === 'lockfile') {
      const range = v.deps().lodash ?? '';
      return {
        exitCode: 0,
        output: 'ok',
        writes: { 'package-lock.json': lock(range.replace(/^[\^~]/, '')) },
      };
    }
    return { exitCode: 0, output: v.label === 'test' ? '1 passing' : '' };
  };
}

async function run(opts: { files: Record<string, string>; world: World; config?: Partial<PipelineConfig> }) {
  const repo = await makeRepo(opts.files);
  const sink = new MemoryEventSink();
  const sandbox = new FakeSandbox(opts.world);
  const pipeline = new ResurrectionPipeline(
    {
      sandbox,
      registry: REGISTRY,
      llm: null,
      sink,
      reporter: new MemoryReporter(),
      clock: fakeClock(),
      vulnerabilities: VULN_DB(),
    },
    { ...CONFIG, ...opts.config },
  );
  const outcome = await pipeline.run({
    jobId: 'job1',
    repo: { owner: 'o', name: 'app', url: 'https://github.com/o/app' },
    jobDir: repo.jobDir,
    preCloned: { commitSha: 'a'.repeat(40), commitDate: '2020-01-01T00:00:00Z' },
  });
  await repo.cleanup();
  return { outcome, sink, sandbox };
}

describe('additional checks (lint, type check) at baseline and final', () => {
  it('reports a check that passed before the changes and fails after as a regression, without undoing the verified fix', async () => {
    const { outcome } = await run({
      files: FILES({ test: 'node test.js', lint: 'eslint .' }),
      // Lint starts failing once lodash is upgraded: the fix is verified by install/test, the check only reports.
      world: world((v) =>
        v.label === 'check' && v.deps().lodash === '^4.17.21' ? { exitCode: 1, output: 'lint error' } : null,
      ),
    });
    expect(outcome.attempts.filter((a) => a.status === 'VERIFIED').map((a) => a.strategyId)).toEqual([
      'npm-vulnerable-dependency',
    ]);
    const lint = outcome.report.extraVerification![0]!.checks.find((c) => c.id === 'lint')!;
    expect(lint).toMatchObject({ baseline: 'passed', final: 'failed', regression: true, improved: false });
    expect(outcome.report.warnings).toContainEqual(expect.stringMatching(/^Regression: Lint .*now failed/));
    expect(reportToMarkdown(outcome.report)).toMatch(/## Additional checks[\s\S]*\*\*regression\*\*/);
    const body = buildPrBody({
      report: outcome.report,
      baseBranch: 'main',
      excluded: [],
      reportUrl: null,
      jobId: 'job1',
    });
    expect(body).toMatch(
      /\*\*Additional checks\*\*[\s\S]*Lint \(lint script\): passed -> failed \(\*\*regression\*\*\)/,
    );
  });

  it('marks checks blocked (not passed) when install fails, and runs nothing for them', async () => {
    const { outcome, sandbox } = await run({
      files: FILES({ test: 'node test.js', lint: 'eslint .' }),
      world: world((v) => (v.label === 'install' ? { exitCode: 1, output: 'npm ERR! weird failure' } : null)),
    });
    expect(sandbox.runs.some((r) => r.label === 'check')).toBe(false);
    const lint = outcome.report.extraVerification![0]!.checks[0]!;
    expect(lint.baseline).toBe('blocked');
    expect(lint.final).toBe('blocked');
    expect(lint.regression).toBe(false);
  });

  it('runs the checks once when nothing changed, and never with network unless configured', async () => {
    const { outcome, sandbox } = await run({
      files: { ...FILES({ test: 'node test.js', lint: 'eslint .' }), 'package-lock.json': lock('4.17.21') },
      world: world(() => null),
    });
    expect(outcome.patch).toBe('');
    const checks = sandbox.runs.filter((r) => r.label === 'check');
    expect(checks).toHaveLength(1);
    expect(checks.every((r) => r.network === 'none')).toBe(true);
    expect(outcome.report.extraVerification![0]!.checks[0]).toMatchObject({
      baseline: 'passed',
      final: 'passed',
    });
  });
});

describe('runtime probe', () => {
  const probeOutput = (paths: string[], status = 200) =>
    [
      'RR-PROBE {"up":true,"port":3000}',
      ...paths.map((p) => `RR-PROBE ${JSON.stringify({ path: p, status })}`),
      '--- application log (tail) ---',
      'listening on 3000',
    ].join('\n');

  it('is off by default', async () => {
    const { outcome, sandbox } = await run({
      files: FILES({ test: 'node test.js', start: 'node index.js' }),
      world: world(() => null),
    });
    expect(sandbox.runs.some((r) => r.label === 'probe')).toBe(false);
    expect(outcome.report.extraVerification).toBeUndefined();
  });

  it('starts the app without network, probes static GET routes only, and reports each answer', async () => {
    const { outcome, sandbox } = await run({
      files: FILES({ test: 'node test.js', start: 'node index.js' }),
      world: world((v) =>
        v.label === 'probe' ? { exitCode: 0, output: probeOutput(['/', '/health']) } : null,
      ),
      config: { runtimeVerification: { enabled: true, startupTimeoutMs: 20_000 } },
    });
    const probe = sandbox.runs.filter((r) => r.label === 'probe');
    expect(probe).toHaveLength(1);
    expect(probe[0]!.network).toBe('none');
    const argv = probe[0]!.command;
    expect(argv.slice(0, 2)).toEqual(['sh', '-c']);
    expect(argv[2]).toContain('npm run start');
    // Parameterised and non-GET routes are never requested.
    expect(argv.slice(4)).toEqual(['20000', '/', '/health']);
    const r = outcome.report.extraVerification![0]!.runtimeProbe!;
    expect(r).toMatchObject({ status: 'passed', port: 3000 });
    expect(r.endpoints).toEqual([
      { path: '/', status: 200 },
      { path: '/health', status: 200 },
    ]);
  });

  it('reports a server error as failed and a project without a start script as not applicable', async () => {
    const failing = await run({
      files: FILES({ test: 'node test.js', start: 'node index.js' }),
      world: world((v) =>
        v.label === 'probe' ? { exitCode: 3, output: probeOutput(['/', '/health'], 500) } : null,
      ),
      config: { runtimeVerification: { enabled: true, startupTimeoutMs: 20_000 } },
    });
    expect(failing.outcome.report.extraVerification![0]!.runtimeProbe!.status).toBe('failed');

    const noStart = await run({
      files: FILES({ test: 'node test.js' }),
      world: world(() => null),
      config: { runtimeVerification: { enabled: true, startupTimeoutMs: 20_000 } },
    });
    expect(noStart.sandbox.runs.some((r) => r.label === 'probe')).toBe(false);
    expect(noStart.outcome.report.extraVerification![0]!.runtimeProbe!.status).toBe('not-applicable');
  });

  it('never changes health: a failing probe does not demote a revived repository', async () => {
    const { outcome } = await run({
      files: FILES({ test: 'node test.js', start: 'node index.js' }),
      world: world((v) => (v.label === 'probe' ? { exitCode: 2, output: 'RR-PROBE {"up":false}' } : null)),
      config: { runtimeVerification: { enabled: true, startupTimeoutMs: 20_000 } },
    });
    expect(outcome.health).toBe('REVIVED');
    expect(outcome.report.extraVerification![0]!.runtimeProbe!.status).toBe('failed');
  });
});
