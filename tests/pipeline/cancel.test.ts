import { describe, expect, it } from 'vitest';
import { MemoryEventSink } from '@/engine/core/ports';
import { ResurrectionPipeline } from '@/engine/pipeline';
import { fakeClock, FakeRegistry, FakeSandbox, makeRepo, MemoryReporter } from '../helpers/fake-world';

describe('cancellation before the job starts', () => {
  it('a cancel that arrives between claim and start stops the job before cloning or any sandbox run', async () => {
    const repo = await makeRepo({});
    const sandbox = new FakeSandbox(() => ({ exitCode: 0, output: '' }));
    const reporter = new MemoryReporter();
    const outcome = await new ResurrectionPipeline(
      {
        sandbox,
        registry: new FakeRegistry({}),
        llm: null,
        sink: new MemoryEventSink(),
        reporter,
        clock: fakeClock(),
        isCancelled: async () => true,
      },
      {
        maxAttempts: 3,
        jobTimeoutMs: 60_000,
        cloneTimeoutMs: 60_000,
        timeouts: { install: 1000, build: 1000, test: 1000 },
        networkForBuild: false,
      },
    ).run({
      jobId: 'j',
      repo: { owner: 'o', name: 'r', url: 'https://github.com/o/r' },
      jobDir: repo.jobDir,
    });
    await repo.cleanup();
    expect(outcome.status).toBe('CANCELLED');
    expect(sandbox.runs).toEqual([]);
    expect(reporter.statuses).toEqual(['CANCELLED']);
    expect(outcome.patch).toBe('');
  });
});
