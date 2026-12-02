import path from 'node:path';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

/** .env.example ships empty placeholders; treat them as unset. */
const blankToUndefined = <T extends z.ZodType>(s: T) =>
  z.preprocess((v) => (v === '' ? undefined : v), s.optional());

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REPOREVIVE_DATA_DIR: z.string().default('./.data'),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
  JOB_TIMEOUT_MINUTES: z.coerce.number().min(5).max(240).default(45),
  MAX_REPAIR_ATTEMPTS: z.coerce.number().int().min(0).max(50).default(12),
  MAX_SUBPROJECTS: z.coerce.number().int().min(1).max(10).default(4),
  SANDBOX_MEMORY: z
    .string()
    .regex(/^\d+[mg]$/i)
    .default('2g'),
  SANDBOX_CPUS: z
    .string()
    .regex(/^\d+(\.\d+)?$/)
    .default('2'),
  SANDBOX_PIDS_LIMIT: z.coerce.number().int().min(64).max(8192).default(512),
  CLONE_TIMEOUT_SECONDS: z.coerce.number().int().min(10).max(1800).default(180),
  INSTALL_TIMEOUT_SECONDS: z.coerce.number().int().min(30).max(3600).default(600),
  BUILD_TIMEOUT_SECONDS: z.coerce.number().int().min(30).max(3600).default(600),
  TEST_TIMEOUT_SECONDS: z.coerce.number().int().min(30).max(3600).default(600),
  SANDBOX_NETWORK_FOR_BUILD: bool,
  /** Accept that networked sandbox steps can reach host services or cloud metadata (worker preflight). */
  SANDBOX_ALLOW_EXPOSED_SERVICES: bool,
  MAX_REPO_SIZE_MB: z.coerce.number().int().min(1).max(5000).default(300),
  GITHUB_TOKEN: z.string().optional(),
  LLM_API_KEY: z.string().optional(),
  LLM_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  LLM_MODEL: z.string().default('gpt-4o-mini'),
  LLM_MAX_ATTEMPTS_PER_ISSUE: z.coerce.number().int().min(1).max(10).default(3),
  LLM_MAX_REQUESTS: z.coerce.number().int().min(1).max(500).default(30),
  LLM_MAX_TOKENS: z.coerce.number().int().min(1000).max(20_000_000).default(400_000),
  MAX_FILES_MODIFIED: z.coerce.number().int().min(1).max(1000).default(50),
  MAX_PATCH_KB: z.coerce.number().int().min(1).max(20_480).default(1024),
  ANALYSIS_MAX_FILES: z.coerce.number().int().min(100).max(200_000).default(20_000),
  ANALYSIS_MAX_FILE_KB: z.coerce.number().int().min(16).max(8192).default(512),
  ANALYSIS_MAX_TOTAL_MB: z.coerce.number().int().min(1).max(2048).default(128),
  ANALYSIS_TIMEOUT_SECONDS: z.coerce.number().int().min(10).max(1800).default(120),
  /** Vulnerability database used on the host: osv (api.osv.dev) or off. */
  VULN_DB: z.enum(['osv', 'off']).default('osv'),
  /** Start the app in the sandbox and probe it over localhost after the final verification (Node.js start script). */
  RUNTIME_VERIFICATION: bool,
  RUNTIME_STARTUP_SECONDS: z.coerce.number().int().min(5).max(600).default(60),
  /** Seconds a stopping worker waits for running jobs before handing them back for recovery. */
  WORKER_SHUTDOWN_GRACE_SECONDS: z.coerce.number().int().min(0).max(3600).default(60),
  // GitHub App (user-to-server OAuth) for sign-in and pull requests. All optional; the feature is off unless all are set.
  GITHUB_APP_CLIENT_ID: blankToUndefined(z.string()),
  GITHUB_APP_CLIENT_SECRET: blankToUndefined(z.string()),
  GITHUB_APP_SLUG: blankToUndefined(z.string().regex(/^[A-Za-z0-9-]+$/)),
  /** Set (e.g. "public_repo") to sign in with an OAuth App instead of a GitHub App; enables forking third-party repos. */
  GITHUB_OAUTH_SCOPE: blankToUndefined(z.string().regex(/^[a-z_:]+( [a-z_:]+)*$/)),
  APP_BASE_URL: blankToUndefined(z.string().url()),
  SESSION_SECRET: blankToUndefined(z.string().min(32)),
  /** base64 of 32 random bytes. */
  TOKEN_ENCRYPTION_KEY: blankToUndefined(z.string()),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(1000).default(5),
});

export interface GithubAppConfig {
  clientId: string;
  clientSecret: string;
  slug: string | null;
  /** OAuth scope to request. Non-null means OAuth App mode (no installations, tokens do not expire). */
  scope: string | null;
  baseUrl: string;
  sessionSecret: string;
  encryptionKey: Buffer;
}

function githubConfig(e: z.infer<typeof EnvSchema>): GithubAppConfig | null {
  const any = [
    e.GITHUB_APP_CLIENT_ID,
    e.GITHUB_APP_CLIENT_SECRET,
    e.APP_BASE_URL,
    e.SESSION_SECRET,
    e.TOKEN_ENCRYPTION_KEY,
  ].some(Boolean);
  if (!any) return null;
  if (
    !e.GITHUB_APP_CLIENT_ID ||
    !e.GITHUB_APP_CLIENT_SECRET ||
    !e.APP_BASE_URL ||
    !e.SESSION_SECRET ||
    !e.TOKEN_ENCRYPTION_KEY
  )
    throw new Error(
      'Invalid configuration: GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET, APP_BASE_URL, SESSION_SECRET and TOKEN_ENCRYPTION_KEY must all be set to enable GitHub integration.',
    );
  const key = Buffer.from(e.TOKEN_ENCRYPTION_KEY, 'base64');
  if (key.length !== 32)
    throw new Error('Invalid configuration: TOKEN_ENCRYPTION_KEY must be base64 of exactly 32 bytes.');
  return {
    clientId: e.GITHUB_APP_CLIENT_ID,
    clientSecret: e.GITHUB_APP_CLIENT_SECRET,
    slug: e.GITHUB_APP_SLUG ?? null,
    scope: e.GITHUB_OAUTH_SCOPE ?? null,
    baseUrl: e.APP_BASE_URL.replace(/\/$/, ''),
    sessionSecret: e.SESSION_SECRET,
    encryptionKey: key,
  };
}

export type AppConfig = ReturnType<typeof loadConfig>;

let cached: AppConfig | null = null;

export function loadConfig(env: Record<string, string | undefined> = process.env) {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${msg}`);
  }
  const e = parsed.data;
  return {
    databaseUrl: e.DATABASE_URL,
    dataDir: path.resolve(e.REPOREVIVE_DATA_DIR),
    workerConcurrency: e.WORKER_CONCURRENCY,
    jobTimeoutMs: e.JOB_TIMEOUT_MINUTES * 60_000,
    maxAttempts: e.MAX_REPAIR_ATTEMPTS,
    maxProjects: e.MAX_SUBPROJECTS,
    llmMaxPerIssue: e.LLM_MAX_ATTEMPTS_PER_ISSUE,
    llmBudget: { maxRequests: e.LLM_MAX_REQUESTS, maxTokens: e.LLM_MAX_TOKENS },
    maxFilesModified: e.MAX_FILES_MODIFIED,
    maxPatchBytes: e.MAX_PATCH_KB * 1024,
    analysis: {
      maxFiles: e.ANALYSIS_MAX_FILES,
      maxFileBytes: e.ANALYSIS_MAX_FILE_KB * 1024,
      maxTotalBytes: e.ANALYSIS_MAX_TOTAL_MB * 1024 * 1024,
      timeBudgetMs: e.ANALYSIS_TIMEOUT_SECONDS * 1000,
    },
    vulnDb: e.VULN_DB,
    runtimeVerification: {
      enabled: e.RUNTIME_VERIFICATION,
      startupTimeoutMs: e.RUNTIME_STARTUP_SECONDS * 1000,
    },
    shutdownGraceMs: e.WORKER_SHUTDOWN_GRACE_SECONDS * 1000,
    sandbox: { memory: e.SANDBOX_MEMORY, cpus: e.SANDBOX_CPUS, pidsLimit: e.SANDBOX_PIDS_LIMIT },
    cloneTimeoutMs: e.CLONE_TIMEOUT_SECONDS * 1000,
    timeouts: {
      install: e.INSTALL_TIMEOUT_SECONDS * 1000,
      build: e.BUILD_TIMEOUT_SECONDS * 1000,
      test: e.TEST_TIMEOUT_SECONDS * 1000,
    },
    networkForBuild: e.SANDBOX_NETWORK_FOR_BUILD,
    allowExposedServices: e.SANDBOX_ALLOW_EXPOSED_SERVICES,
    maxRepoSizeMb: e.MAX_REPO_SIZE_MB,
    githubToken: e.GITHUB_TOKEN || null,
    llm: e.LLM_API_KEY ? { apiKey: e.LLM_API_KEY, baseUrl: e.LLM_BASE_URL, model: e.LLM_MODEL } : null,
    rateLimitPerMinute: e.RATE_LIMIT_PER_MINUTE,
    github: githubConfig(e),
  };
}

export function config(): AppConfig {
  cached ??= loadConfig();
  return cached;
}
