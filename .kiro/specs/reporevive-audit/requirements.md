# RepoRevive audit and upgrade (2.1)

## Audit findings (verified against commit 165022e)

Confirmed bugs:

- A1 (publishing, multi-project): `afterJob` publishes `outcome.workspace.changes()`, the root workspace only. Fixes kept
  in sub-projects (`client/`, `server/`) are in the patch but are silently left out of the pull request.
- A2 (cancel): cancelling a job that a worker has claimed but not started (QUEUED with `lockedBy`) updates nothing and
  still answers `{ ok: true }`; the job then runs uncancelled.
- A3 (worker shutdown): SIGINT/SIGTERM makes `isCancelled()` true, so running jobs end as CANCELLED ("cancelled by
  user") although nobody cancelled them, and the new restart-on-crash recovery cannot pick them up.
- A4 (recovery): a stale job with `cancelRequested` is restarted instead of cancelled; a restart keeps stale
  `baseline`, `final`, `analysis`, `errorCode`, `errorMessage`, `runtime`, `finishedAt`.
- A5 (validation): defaults for job settings live in five places (form, zod, `createJob`, Prisma, pipeline). Unknown
  body keys are silently dropped; the 400 message is outdated; `autoRepair=false` with a PR mode is accepted although
  it can never publish anything.
- A6 (events): the client event type list is hand-copied from the engine union; nothing checks they agree.
- A7 (docs/UI): the form hint and page metadata say "Node.js, Python or Rust" (Go, Java, static sites are supported).

Verified correct: form → API → `createJob` → Prisma → worker → pipeline carry `publishMode`, `allowFork`,
`allowPartial`, `deepAnalysis`, `autoRepair`; migrations are applied; SSE resumes by `seq`.

## Requirements

- R1 One shared, strict zod schema (`src/lib/job-settings.ts`) for the create request; defaults defined once; unknown
  keys and contradictory settings are rejected with field-level messages.
- R2 Publishing uses the same merged, root-relative change list as the patch (A1).
- R3 Cancel is never a silent no-op (A2). Shutdown leaves running jobs for recovery and kills their containers (A3).
  Recovery cancels jobs with a pending cancel and resets derived columns on restart (A4).
- R4 A typed event-name list shared by engine, sink and client (A6).
- R5 Repairability: every finding gets `repairClass` (A automatic, B AI-assisted with tests + independent review,
  C human), `risk`, `requiredVerification`, `humanReview`, and an `assurance` level (confirmed, probable, potential,
  informational). Static findings of class A/B enter the repair loop as issues with line-independent fingerprints.
- R6 Deterministic static repairs: letter-case-only broken JS/TS imports (rewrite the specifier), undocumented env
  variables (append empty keys to the existing example file, verified statically).
- R7 AI repair of class-B findings only when the project has a test suite, the proposal adds or changes a test
  file, and the independent reviewer approves; otherwise nothing is proposed.
- R8 Symbol-level intelligence for JS/TS with the TypeScript AST: exported names, functions/classes/methods with
  parameters, async, calls, side-effect categories, throws. Cross-module findings: named import of a missing export,
  `fetch('/api/...')` to a route that does not exist (Next.js), `prisma.<model>` not in `schema.prisma`.
- R9 Additional checks (type check, lint, `go vet`) run at baseline and final, reported separately with explicit
  statuses; a check that passed at baseline and fails at the end is reported as a regression.
- R10 Optional runtime verification (`RUNTIME_VERIFICATION=1`): for Node projects with a `start` script, start the app
  inside the sandbox (network none), probe discovered GET routes on localhost from inside the container, stop it, and
  report passed/failed/timeout/not-applicable. It never affects acceptance of individual fixes.

## Out of scope (reported)

Playwright browser tests, database service containers, Python/Go runtime probes.
