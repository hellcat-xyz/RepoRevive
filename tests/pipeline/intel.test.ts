import { describe, expect, it } from 'vitest';
import { MemoryEventSink } from '@/engine/core/ports';
import { ResurrectionPipeline, type PipelineConfig } from '@/engine/pipeline';
import { buildPrBody } from '@/engine/publish/body';
import {
  advisory,
  fakeClock,
  FakeRegistry,
  FakeSandbox,
  FakeVulnDb,
  makeRepo,
  MemoryReporter,
  readTree,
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

const TOKEN = 'ghp_' + 'Q1w2E3r4T5y6U7i8O9p0A1s2D3f4G5h6J7k8';

const lock = (version: string) =>
  JSON.stringify(
    {
      name: 'vuln-app',
      lockfileVersion: 3,
      packages: { '': { dependencies: { lodash: '^4.17.0' } }, 'node_modules/lodash': { version } },
    },
    null,
    2,
  ) + '\n';

const FILES = {
  'package.json':
    JSON.stringify(
      {
        name: 'vuln-app',
        version: '1.0.0',
        scripts: { test: 'node test.js' },
        dependencies: { lodash: '^4.17.0' },
      },
      null,
      2,
    ) + '\n',
  'package-lock.json': lock('4.17.15'),
  'index.js':
    "const _ = require('lodash');\nconst cfg = require('./config');\nmodule.exports = _.identity(cfg);\n",
  'config.js': `module.exports = { token: '${TOKEN}' };\n`,
  'test.js': "require('./index');\n",
};

/** Install and tests pass; the lockfile command resolves lodash to the lowest version allowed by the range. */
const world: World = (v) => {
  if (v.label === 'lockfile') {
    const range = v.deps().lodash ?? '';
    return {
      exitCode: 0,
      output: 'updated',
      writes: { 'package-lock.json': lock(range.replace(/^[\^~]/, '')) },
    };
  }
  if (v.label === 'install')
    return { exitCode: 0, output: `added 1 package\nnpm notice using auth ${TOKEN}` };
  if (v.label === 'test') return { exitCode: 0, output: '1 passing' };
  return { exitCode: 0, output: '' };
};

const REGISTRY = new FakeRegistry({
  lodash: simplePackument('lodash', [
    ['4.17.15', '2019-07-19T00:00:00Z'],
    ['4.17.21', '2021-02-20T00:00:00Z'],
    ['5.0.0', '2025-01-01T00:00:00Z'],
  ]),
});

async function run(opts: {
  db: FakeVulnDb;
  config?: Partial<PipelineConfig>;
  files?: Record<string, string>;
}) {
  const repo = await makeRepo(opts.files ?? FILES);
  const sink = new MemoryEventSink();
  const reporter = new MemoryReporter();
  const pipeline = new ResurrectionPipeline(
    {
      sandbox: new FakeSandbox(world),
      registry: REGISTRY,
      llm: null,
      sink,
      reporter,
      clock: fakeClock(),
      vulnerabilities: opts.db,
    },
    { ...CONFIG, ...opts.config },
  );
  const outcome = await pipeline.run({
    jobId: 'job1',
    repo: { owner: 'o', name: 'vuln-app', url: 'https://github.com/o/vuln-app' },
    jobDir: repo.jobDir,
    preCloned: { commitSha: 'a'.repeat(40), commitDate: '2020-01-01T00:00:00Z' },
  });
  const tree = await readTree(repo.repoDir);
  await repo.cleanup();
  return { outcome, sink, reporter, tree };
}

const VULN_DB = () =>
  new FakeVulnDb({ 'npm:lodash@4.17.15': [advisory('GHSA-p6mc-m468-83gw', ['4.17.21'], 'high')] });

describe('repository intelligence in the pipeline', () => {
  it('finds the vulnerable dependency, upgrades it within the major version, verifies it, and marks the finding fixed', async () => {
    const { outcome, sink, reporter, tree } = await run({ db: VULN_DB() });
    expect(outcome.status).toBe('COMPLETED');
    expect(outcome.health).toBe('REVIVED');

    const kept = outcome.attempts.filter((a) => a.status === 'VERIFIED');
    expect(kept.map((a) => a.strategyId)).toEqual(['npm-vulnerable-dependency']);
    expect(JSON.parse(tree['package.json']!).dependencies.lodash).toBe('^4.17.21');
    expect(tree['package-lock.json']).toContain('"version": "4.17.21"');
    expect(outcome.patch).toContain('+    "lodash": "^4.17.21"');

    const intel = outcome.report.intel!;
    const vuln = intel.findings.find((f) => f.rule === 'dependency/vulnerable')!;
    expect(vuln).toMatchObject({
      status: 'fixed',
      severity: 'high',
      confidence: 'high',
      autoRepairSafe: true,
      package: 'lodash',
    });
    const secret = intel.findings.find((f) => f.rule === 'secret/github-token')!;
    expect(secret).toMatchObject({ status: 'open', file: 'config.js', autoRepairSafe: false });
    expect(intel.coverage.vulnerabilityCheck).toBe('checked');
    expect(intel.plan!.items.find((i) => i.category === 'vulnerable-dependency')).toMatchObject({
      action: 'auto-repair',
      status: 'repaired',
    });
    expect(intel.plan!.items.find((i) => i.category === 'secret/github-token')).toMatchObject({
      action: 'human-review',
    });

    const roles = intel.agents.map((a) => a.role);
    expect(roles.slice(0, 3)).toEqual(['intelligence', 'bug-hunter', 'planner']);
    expect(roles).toContain('verifier');
    expect(reporter.agents.map((a) => a.seq)).toEqual(intel.agents.map((a) => a.seq));
    expect(reporter.intel!.findings.find((f) => f.rule === 'dependency/vulnerable')!.status).toBe('fixed');
    expect(sink.events.some((e) => e.type === 'intel')).toBe(true);

    // The secret never appears in events, the report, or the patch.
    expect(JSON.stringify(sink.events)).not.toContain(TOKEN);
    expect(JSON.stringify(outcome.report)).not.toContain(TOKEN);

    const body = buildPrBody({
      report: outcome.report,
      baseBranch: 'main',
      excluded: [],
      reportUrl: null,
      jobId: 'job1',
    });
    expect(body).toContain('## Repository analysis');
    expect(body).toMatch(/Findings addressed by this pull request[\s\S]*lodash@4\.17\.15/);
    expect(body).toMatch(/Security findings left for review[\s\S]*GitHub token/);
    expect(body).not.toContain(TOKEN);
  });

  it('with automatic repair off, analyses and reports but changes nothing', async () => {
    const { outcome, tree } = await run({ db: VULN_DB(), config: { autoRepair: false } });
    expect(outcome.status).toBe('COMPLETED');
    expect(outcome.attempts).toEqual([]);
    expect(outcome.patch).toBe('');
    expect(tree['package.json']).toBe(FILES['package.json']);
    expect(outcome.report.intel!.options.autoRepair).toBe(false);
    expect(outcome.report.intel!.findings.find((f) => f.rule === 'dependency/vulnerable')!.status).toBe(
      'open',
    );
  });

  it('leaves major-only fixes as suggestions and never claims a check that failed', async () => {
    const majorOnly = new FakeVulnDb({ 'npm:lodash@4.17.15': [advisory('GHSA-x', ['5.0.0'])] });
    const a = await run({ db: majorOnly });
    expect(a.outcome.attempts.map((x) => `${x.strategyId}:${x.status}`)).toEqual(['manual:SUGGESTED']);
    expect(a.outcome.patch).toBe('');
    expect(
      a.outcome.report.intel!.plan!.items.find((i) => i.category === 'vulnerable-dependency')!.action,
    ).toBe('human-review');

    const down = VULN_DB();
    down.fail = true;
    const b = await run({ db: down });
    expect(b.outcome.status).toBe('COMPLETED');
    expect(b.outcome.report.intel!.coverage.vulnerabilityCheck).toBe('failed');
    expect(b.outcome.report.intel!.findings.some((f) => f.rule === 'dependency/vulnerable')).toBe(false);
  });

  it('with deep analysis off, keeps the inventory and skips rules, graph and vulnerability lookups', async () => {
    const db = VULN_DB();
    const { outcome } = await run({ db, config: { deepAnalysis: false } });
    expect(db.queries).toEqual([]);
    const intel = outcome.report.intel!;
    expect(intel.architecture).toBeNull();
    expect(intel.findings).toEqual([]);
    expect(intel.summary.languages.map((l) => l.language)).toEqual(['JavaScript']);
    expect(intel.coverage.notAnalyzed).toEqual([{ reason: 'deep analysis turned off', count: 3 }]);
  });

  it('stops before verifying a fix that would exceed the files-modified budget', async () => {
    const { outcome, sink } = await run({ db: VULN_DB(), config: { maxFilesModified: 1 } });
    expect(outcome.attempts.filter((a) => a.status === 'VERIFIED')).toEqual([]);
    expect(outcome.patch).toBe('');
    expect(outcome.report.intel!.limitsReached).toEqual([
      expect.stringMatching(/Files-modified budget of 1/),
    ]);
    expect(sink.events.some((e) => e.type === 'log' && /Files-modified budget/.test(e.message))).toBe(true);
  });
});
