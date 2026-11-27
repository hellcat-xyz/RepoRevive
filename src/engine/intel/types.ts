/** Repository intelligence: inventory, architecture, findings, plan and agent records. */

export type FindingCategory = 'bug' | 'dependency' | 'security' | 'secret' | 'configuration' | 'architecture';
export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type Confidence = 'high' | 'medium' | 'low';
export type FindingStatus = 'open' | 'fixed' | 'not-verified';
export type FindingSource = 'static-analysis' | 'osv' | 'baseline';

export interface Finding {
  /** Stable identity, e.g. `secret:aws-access-key:config/prod.js:12`. */
  fingerprint: string;
  rule: string;
  category: FindingCategory;
  severity: FindingSeverity;
  confidence: Confidence;
  title: string;
  /** Project folder ("" = root) or package the finding belongs to. */
  project?: string;
  package?: string;
  /** OSV ecosystem for dependency findings. */
  ecosystem?: string;
  file?: string;
  line?: number;
  /** Redacted evidence. Never contains a secret value. */
  evidence: string;
  rootCause: string;
  /** Command or diagnostic that reproduces/confirms the finding. */
  reproduction?: string;
  suggestedRepair: string;
  autoRepairSafe: boolean;
  source: FindingSource;
  status: FindingStatus;
  /** Advisory ids for dependency findings. */
  references?: string[];
}

export type FileClass =
  | 'source'
  | 'test'
  | 'manifest'
  | 'lockfile'
  | 'ci'
  | 'docker'
  | 'env'
  | 'docs'
  | 'config'
  | 'generated'
  | 'binary'
  | 'other';

export interface InventoryFile {
  path: string;
  size: number;
  cls: FileClass;
  language?: string;
}

export type ExclusionReason = 'gitignored' | 'dependency-or-build-dir' | 'binary' | 'oversize' | 'limit';

export interface Evidence {
  name: string;
  evidence: string;
}

export interface Inventory {
  files: InventoryFile[];
  totals: { files: number; bytes: number; directories: number };
  byClass: Partial<Record<FileClass, number>>;
  languages: { language: string; files: number; bytes: number }[];
  packageManagers: Evidence[];
  monorepoTools: Evidence[];
  frameworks: Evidence[];
  /** Folders that contain a manifest (packages of a monorepo, or the root). */
  packages: { folder: string; manifest: string; name: string | null }[];
  excluded: { reason: ExclusionReason; count: number; examples: string[] }[];
  truncated: { reason: string } | null;
}

export interface ModuleSummary {
  name: string;
  files: number;
  languages: string[];
  /** Short, factual responsibility description derived from contents (routes, models, tests...). */
  role: string;
  dependsOn: string[];
}

export interface Architecture {
  nodes: number;
  edges: number;
  unresolvedExternal: number;
  modules: ModuleSummary[];
  cycles: string[][];
  entryPoints: string[];
  hubs: { file: string; importedBy: number }[];
  routes: { method: string; path: string; file: string; line: number; framework: string }[];
  models: { name: string; file: string; line: number; orm: string }[];
  authFiles: string[];
  testLinks: { test: string; sources: string[] }[];
  unreferenced: string[];
  crossPackage: { from: string; to: string }[];
  /** Files whose imports were parsed. */
  parsedFiles: number;
}

export interface Coverage {
  filesSeen: number;
  sourceFiles: number;
  sourceFilesAnalyzed: number;
  /** 0..100: analysed source files / source files seen. */
  percent: number;
  notAnalyzed: { reason: string; count: number }[];
  unsupportedLanguages: string[];
  /** Ecosystems detected in the inventory without an execution adapter. */
  notExecuted: string[];
  vulnerabilityCheck: 'checked' | 'disabled' | 'failed' | 'no-lockfile-versions' | 'skipped';
  durationMs: number;
}

export type PlanAction = 'auto-repair' | 'human-review' | 'informational';
export type PlanRisk = 'low' | 'medium' | 'high';

export interface PlanItem {
  id: string;
  title: string;
  project: string;
  /** Issue/finding fingerprints grouped under this item. */
  fingerprints: string[];
  category: string;
  severity: FindingSeverity;
  action: PlanAction;
  risk: PlanRisk;
  reason: string;
  dependsOn: string[];
  conflictsWith: string[];
  status: 'planned' | 'repaired' | 'attempted' | 'open';
}

export interface RepairPlan {
  items: PlanItem[];
  summary: { autoRepair: number; humanReview: number; informational: number };
}

export type AgentRole = 'intelligence' | 'bug-hunter' | 'planner' | 'developer' | 'reviewer' | 'verifier';
export type AgentKind = 'deterministic' | 'llm' | 'sandbox';

export interface AgentRunRecord {
  seq: number;
  role: AgentRole;
  kind: AgentKind;
  status: 'completed' | 'rejected' | 'failed' | 'skipped';
  summary: string;
  model?: string;
  promptTokens?: number;
  completionTokens?: number;
  durationMs: number;
  /** Fingerprint of the issue the run was about, if any. */
  fingerprint?: string;
}

export interface IntelSummary {
  languages: Inventory['languages'];
  frameworks: Evidence[];
  packageManagers: Evidence[];
  monorepoTools: Evidence[];
  packages: number;
  filesScanned: number;
  coverage: Coverage;
  architecture: Pick<Architecture, 'nodes' | 'edges' | 'entryPoints'> & {
    modules: number;
    cycles: number;
    routes: number;
    models: number;
  };
  severity: Record<FindingSeverity, number>;
}

export interface RepositoryIntel {
  inventory: Omit<Inventory, 'files'>;
  architecture: Architecture | null;
  coverage: Coverage;
  findings: Finding[];
  plan: RepairPlan | null;
  summary: IntelSummary;
}

export const SEVERITY_ORDER: Record<FindingSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};
