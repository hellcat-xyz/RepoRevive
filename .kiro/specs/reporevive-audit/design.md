# RepoRevive audit and upgrade (2.1): design

## Job settings (R1)

`src/lib/job-settings.ts` holds the strict zod schema, the defaults and the field-level error mapping. The form
seeds its state from `JOB_SETTING_DEFAULTS`, the API route parses with `CreateResurrectionSchema`, `createJob` falls
back to the same defaults, and `src/server/job-config.ts#pipelineConfigFor` maps the persisted row onto
`PipelineConfig`. Publish settings (`publishMode`, `allowFork`, `allowPartial`) stay on the row and are read by the
publication worker; analysis settings (`deepAnalysis`, `autoRepair`) reach the pipeline. No schema change was needed:
all five columns exist since migration `20261210000000_repository_intelligence`.

## Jobs, cancel and recovery (R3)

- Cancel: QUEUED without a lock is cancelled directly; anything else sets `cancelRequested`. The pipeline checks the
  flag before cloning, between stages and before each repair attempt.
- Shutdown: running jobs get `shutdownGraceMs`, then their containers are reaped, their reporter is silenced and the
  lock is released. Recovery restarts them once from a fresh clone (derived columns reset) or cancels them when a
  cancel is pending.

## Repairability (R5-R7)

`intel/repairability.ts#classifyFinding` is pure. `intel/finding-issues.ts#FindingTracker` turns class A/B findings
into repair-loop issues (`step: 'static'`, line-independent fingerprints) and re-scans them on every verification,
so `decideAcceptance` keeps a fix only when the finding is gone and nothing regressed. Strategies: `npm-import-case`
(class A), `env-example-document` (class A, `VERIFIED_STATIC`, in the pipeline), `llm-source-fix` (class B, gated by
`staticPolicyRefusal` and the test-file requirement).

## Symbols and cross-module checks (R8)

`intel/symbols.ts` parses JS/TS with `typescript.createSourceFile` (no type checking) and scans Python `def`/`class`
lines. `typescript` is therefore a runtime dependency of the worker. `intel/cross-module.ts` emits missing-export,
broken-API-reference and unknown-Prisma-model findings only when both ends are known.

## Additional checks and runtime probe (R9, R10)

- `Ecosystem.checks` returns `CheckPlan`s; `Verifier.runChecks` runs them after a `verify` (network none unless
  `SANDBOX_NETWORK_FOR_BUILD`), or marks them `blocked` when install did not pass. The pipeline runs them after the
  baseline and after the final verification (reusing the baseline results when the code did not change).
- `core/verification.ts#compareChecks` pairs baseline and final by id; `regression` iff baseline `passed` and final
  anything else. Regressions become report warnings.
- `Verifier.probeRuntime` runs the fixed `runtime-probe.ts` template (`sh -c` with an allow-listed start command;
  probe script passed in the `RR_PROBE` env var; paths passed as argv after `PROBE_PATH_RE` filtering) with network
  `none`. `extra-verification.ts#probePaths` selects `/` plus static GET routes of the project folder.
- Results are attached as `report.extraVerification`, rendered in Markdown, the PR body and `ExtraChecksPanel`.
  Neither checks nor the probe affect acceptance or health.
