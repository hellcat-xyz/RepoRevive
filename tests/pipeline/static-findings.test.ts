import { describe, expect, it } from 'vitest';
import { MemoryEventSink } from '@/engine/core/ports';
import { ResurrectionPipeline, type PipelineConfig } from '@/engine/pipeline';
import {
  fakeClock,
  FakeRegistry,
  FakeSandbox,
  makeRepo,
  MemoryReporter,
  readTree,
  type World,
} from '../helpers/fake-world';

const CONFIG: PipelineConfig = {
  maxAttempts: 10,
  jobTimeoutMs: 60 * 60_000,
  cloneTimeoutMs: 60_000,
  timeouts: { install: 60_000, build: 60_000, test: 60_000 },
  networkForBuild: false,
};

const pkg = (scripts: Record<string, string>) =>
  JSON.stringify({ name: 'app', version: '1.0.0', scripts }, null, 2) + '\n';

/** Linux is case-sensitive: the test fails while index.js still requires "./Utils". */
const world: World = (v) => {
  if (v.label === 'test') {
    const idx = v.read('index.js') ?? '';
    return idx.includes("'./Utils'")
      ? { exitCode: 1, output: "Error: Cannot find module './Utils'\nRequire stack:\n- /workspace/index.js" }
      : { exitCode: 0, output: '1 passing' };
  }
  return { exitCode: 0, output: '' };
};

async function run(files: Record<string, string>, config: Partial<PipelineConfig> = {}) {
  const repo = await makeRepo(files);
  const sink = new MemoryEventSink();
  const pipeline = new ResurrectionPipeline(
    {
      sandbox: new FakeSandbox(world),
      registry: new FakeRegistry({}),
      llm: null,
      sink,
      reporter: new MemoryReporter(),
      clock: fakeClock(),
    },
    { ...CONFIG, ...config },
  );
  const outcome = await pipeline.run({
    jobId: 'job1',
    repo: { owner: 'o', name: 'app', url: 'https://github.com/o/app' },
    jobDir: repo.jobDir,
    preCloned: { commitSha: 'a'.repeat(40), commitDate: '2022-01-01T00:00:00Z' },
  });
  const tree = await readTree(repo.repoDir);
  await repo.cleanup();
  return { outcome, sink, tree };
}

const FILES = {
  'package.json': pkg({ test: 'node test.js' }),
  'index.js': "const u = require('./Utils');\nmodule.exports = u.twice(process.env.API_URL);\n",
  'utils.js': 'exports.twice = (x) => [x, x];\n',
  'test.js': "require('./index');\n",
  '.env.example': 'PORT=3000\n',
};

describe('static findings in the repair loop', () => {
  it('classifies the letter-case import as class A, rewrites only the specifier, and verifies it in the sandbox', async () => {
    const { outcome, tree } = await run(FILES);
    const finding = outcome.report.intel!.findings.find((f) => f.rule === 'bug/broken-import')!;
    expect(finding).toMatchObject({ repairClass: 'A', humanReview: false, status: 'fixed' });

    const fix = outcome.attempts.find((a) => a.strategyId === 'npm-import-case')!;
    expect(fix.status).toBe('VERIFIED');
    expect(tree['index.js']).toBe(
      "const u = require('./utils');\nmodule.exports = u.twice(process.env.API_URL);\n",
    );
    // The target file is never renamed or created.
    expect(Object.keys(tree).filter((p) => /utils/i.test(p))).toEqual(['utils.js']);
    expect(outcome.health).toBe('REVIVED');
  });

  it('documents variables read in code in the example env file, with empty values, verified statically', async () => {
    const { outcome, tree } = await run(FILES);
    const env = outcome.attempts.find((a) => a.strategyId === 'env-example-document')!;
    expect(env.status).toBe('VERIFIED_STATIC');
    expect(tree['.env.example']).toMatch(/^PORT=3000\n[\s\S]*\nAPI_URL=\n$/);
    expect(outcome.patch).toContain('+API_URL=');
  });

  it('changes nothing with automatic repair off, and keeps the findings open', async () => {
    const { outcome, tree } = await run(FILES, { autoRepair: false });
    expect(outcome.attempts).toEqual([]);
    expect(tree['index.js']).toBe(FILES['index.js']);
    expect(tree['.env.example']).toBe(FILES['.env.example']);
    expect(outcome.report.intel!.findings.find((f) => f.rule === 'bug/broken-import')!.status).not.toBe(
      'fixed',
    );
  });
});
