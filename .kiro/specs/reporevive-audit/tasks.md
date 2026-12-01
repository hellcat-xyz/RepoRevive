# RepoRevive audit and upgrade (2.1): tasks

`[x]` done and covered by tests. `[ ]` not done.

- [x] A5/R1 Shared strict job-settings schema, defaults in one place, field-level 400s (`tests/unit/job-settings.test.ts`)
- [x] R1 Persisted settings reach the pipeline (`pipelineConfigFor`, tested)
- [x] A1/R2 Publishing uses the merged root-relative change list (`outcome.changes`)
- [x] A2/R3 Cancel is never a silent no-op; a cancel before start stops the job before cloning (`tests/pipeline/cancel.test.ts`)
- [x] A3/A4/R3 Shutdown hands jobs back; recovery cancels pending cancels and resets derived columns
- [x] A6/R4 Typed event-name list shared by engine, sink and client (compile-time exhaustiveness checks)
- [x] A7 Form hint and metadata list every supported ecosystem
- [x] R5 Repairability classes and assurance levels (`tests/unit/repair-policy.test.ts`, property tests)
- [x] R6 Letter-case import fix and env documentation fix, end to end (`tests/pipeline/static-findings.test.ts`)
- [x] R7 AI repair policy for class-B findings (`staticPolicyRefusal`, test-file requirement)
- [x] R8 TypeScript-AST symbols and cross-module findings; `typescript` moved to runtime dependencies
- [x] R9 Additional checks at baseline and final, regressions reported (`tests/pipeline/extra-verification.test.ts`,
      `tests/property/checks.test.ts`)
- [x] R10 Optional runtime probe, wired into the final verification and reported (same tests)
- [x] Report Markdown, PR body and dashboard show additional checks and the probe with distinct statuses
- [x] Dashboard no longer claims "nothing was pushed" for PR jobs
- [x] README and `.env.example` document budgets, `VULN_DB`, runtime verification and shutdown grace
- [ ] Real-Docker test of the runtime probe (`REPOREVIVE_DOCKER_TESTS=1`); not executed here
- [ ] Out of scope (reported): Playwright browser tests, database service containers, Python/Go/Rust/Java probes
