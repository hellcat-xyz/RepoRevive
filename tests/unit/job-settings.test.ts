import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Resurrection } from '@prisma/client';
import { CreateResurrectionSchema, JOB_SETTING_DEFAULTS, settingsErrors } from '@/lib/job-settings';
import { loadConfig } from '@/server/config';
import { pipelineConfigFor } from '@/server/job-config';

const URL = 'https://github.com/o/r';

describe('CreateResurrectionSchema (one schema for form, API and job creation)', () => {
  it('applies the shared defaults', () => {
    const r = CreateResurrectionSchema.parse({ url: URL });
    expect(r).toEqual({ url: URL, ...JOB_SETTING_DEFAULTS });
  });

  it('keeps every explicit setting the form sends', () => {
    const body = {
      url: URL,
      publishMode: 'REVIEW_PR',
      allowFork: true,
      allowPartial: true,
      deepAnalysis: false,
      autoRepair: true,
    };
    expect(CreateResurrectionSchema.parse(body)).toEqual(body);
  });

  it('rejects unknown keys, wrong types and contradictory settings with field-level messages', () => {
    const unknown = CreateResurrectionSchema.safeParse({ url: URL, mergeAutomatically: true });
    expect(unknown.success).toBe(false);
    expect(settingsErrors(unknown.error!)).toEqual([
      { field: 'mergeAutomatically', message: 'Unsupported setting(s): mergeAutomatically' },
    ]);
    const wrong = CreateResurrectionSchema.safeParse({ url: URL, publishMode: 'PUSH_TO_MAIN' });
    expect(settingsErrors(wrong.error!)[0]!.field).toBe('publishMode');
    const bad = CreateResurrectionSchema.safeParse({ url: URL, deepAnalysis: 'yes' });
    expect(settingsErrors(bad.error!)[0]!.field).toBe('deepAnalysis');
    const contradictory = CreateResurrectionSchema.safeParse({
      url: URL,
      publishMode: 'AUTO_PR',
      autoRepair: false,
    });
    expect(settingsErrors(contradictory.error!)).toEqual([
      { field: 'autoRepair', message: expect.stringMatching(/needs automatic repair/) },
    ]);
  });

  it('property: fork and partial permissions are only kept when a pull request is requested', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('PATCH_ONLY', 'REVIEW_PR', 'AUTO_PR'),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (publishMode, allowFork, allowPartial, deepAnalysis) => {
          const r = CreateResurrectionSchema.parse({
            url: URL,
            publishMode,
            allowFork,
            allowPartial,
            deepAnalysis,
            autoRepair: true,
          });
          const pr = publishMode !== 'PATCH_ONLY';
          return (
            r.allowFork === (pr && allowFork) &&
            r.allowPartial === (pr && allowPartial) &&
            r.deepAnalysis === deepAnalysis
          );
        },
      ),
    );
  });
});

describe('pipelineConfigFor (persisted job settings reach the pipeline)', () => {
  it('uses the settings of the job row, not defaults', () => {
    const cfg = loadConfig({ DATABASE_URL: 'postgresql://x@localhost/db', RUNTIME_VERIFICATION: 'true' });
    for (const [deepAnalysis, autoRepair] of [
      [false, false],
      [true, false],
      [false, true],
    ] as const) {
      const p = pipelineConfigFor(
        { deepAnalysis, autoRepair } as Pick<Resurrection, 'deepAnalysis' | 'autoRepair'>,
        cfg,
      );
      expect(p).toMatchObject({ deepAnalysis, autoRepair, maxAttempts: cfg.maxAttempts });
    }
    expect(pipelineConfigFor({ deepAnalysis: true, autoRepair: true }, cfg).runtimeVerification).toEqual({
      enabled: true,
      startupTimeoutMs: 60_000,
    });
  });
});
