import type { Resurrection } from '@prisma/client';
import type { PipelineConfig } from '@/engine/pipeline';
import type { AppConfig } from './config';

type JobSettingsRow = Pick<Resurrection, 'deepAnalysis' | 'autoRepair'>;

/**
 * Pipeline configuration for one job: server-wide limits from env plus the settings persisted on the job row.
 * Pure, so the "the user's choice reaches the pipeline" contract is testable without a worker.
 */
export function pipelineConfigFor(
  job: JobSettingsRow,
  cfg: Pick<
    AppConfig,
    | 'maxAttempts'
    | 'maxProjects'
    | 'llmMaxPerIssue'
    | 'analysis'
    | 'maxFilesModified'
    | 'maxPatchBytes'
    | 'vulnDb'
    | 'jobTimeoutMs'
    | 'cloneTimeoutMs'
    | 'timeouts'
    | 'networkForBuild'
    | 'runtimeVerification'
  >,
): PipelineConfig {
  return {
    maxAttempts: cfg.maxAttempts,
    maxProjects: cfg.maxProjects,
    llmMaxPerIssue: cfg.llmMaxPerIssue,
    deepAnalysis: job.deepAnalysis,
    autoRepair: job.autoRepair,
    analysis: cfg.analysis,
    maxFilesModified: cfg.maxFilesModified,
    maxPatchBytes: cfg.maxPatchBytes,
    vulnDbDisabled: cfg.vulnDb === 'off',
    jobTimeoutMs: cfg.jobTimeoutMs,
    cloneTimeoutMs: cfg.cloneTimeoutMs,
    timeouts: cfg.timeouts,
    networkForBuild: cfg.networkForBuild,
    runtimeVerification: cfg.runtimeVerification,
  };
}
