import type { StoredEventType } from '@/engine/core/ports';
import type { AttemptRecord, Health, JobStatus, StageName } from '@/engine/core/types';
import type { ProjectAnalysis } from '@/engine/ecosystems/types';
import type { ReportVerification, ResurrectionReport } from '@/engine/report';
import type {
  AgentRunRecord,
  Architecture,
  Coverage,
  Finding,
  IntelSummary,
  RepairPlan,
  RepositoryIntel,
} from '@/engine/intel/types';

export type { AgentRunRecord, Finding, IntelSummary, RepairPlan };

/** Live repository intelligence for a job (from RepositoryIntel, Finding and AgentRun rows). */
export interface JobIntelView {
  summary: IntelSummary;
  coverage: Coverage;
  inventory: RepositoryIntel['inventory'];
  architecture: Architecture | null;
  plan: RepairPlan | null;
  findings: Finding[];
  agents: AgentRunRecord[];
}

export type { AttemptRecord, Health, JobStatus, StageName, ResurrectionReport };

/** Shape returned by GET /api/resurrections/:id. */
export interface JobSnapshot {
  id: string;
  repoUrl: string;
  owner: string;
  name: string;
  status: JobStatus;
  health: Health;
  heartbeat: number;
  currentStage: StageName | null;
  commitSha: string | null;
  commitDate: string | null;
  runtime: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  report: ResurrectionReport | null;
  attempts: AttemptRecord[];
  hasPatch: boolean;
  /** Detected ecosystem id (npm, python, rust...) and package manager; null for historic jobs. */
  ecosystem: string | null;
  packageManager: string | null;
  analysis: ProjectAnalysis | null;
  baseline: ReportVerification | null;
  publishMode: 'PATCH_ONLY' | 'REVIEW_PR' | 'AUTO_PR';
  /** True when the viewer owns the job (publication controls are shown only then). */
  owned: boolean;
  options: { deepAnalysis: boolean; autoRepair: boolean };
  /** Null until the analysis stage has run (and for historic jobs). */
  intel: JobIntelView | null;
}

export interface JobSummary {
  id: string;
  owner: string;
  name: string;
  status: JobStatus;
  health: Health;
  heartbeat: number;
  createdAt: string;
  finishedAt: string | null;
}

/** One SSE message. */
export interface ClientEvent {
  seq: number;
  /** Shared with the engine and the event sink (`StoredEventType` in engine/core/ports). */
  type: StoredEventType;
  level: string;
  message: string;
  data: Record<string, unknown> | null;
  ts: string;
}

export const JOB_ID_RE = /^[a-z0-9]{20,40}$/;
