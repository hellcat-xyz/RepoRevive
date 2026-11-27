# RepoRevive 2.0 — Repository Intelligence, Findings, Planning and Agents

Builds on `.kiro/specs/reporevive-v2` (ecosystems, sandbox, publishing). Existing behaviour (repair loop,
rollback, acceptance, patch, report, SSE, publication) is preserved.

## Baseline (inspection of the existing code)

- Analysis is per ecosystem and manifest-centric (`ProjectAnalysis`): no repository-wide inventory, no
  import graph, no security or vulnerability scanning, no record of what was and was not analysed.
- The repair loop works only from failures of install/build/test plus a few static issues.
- One LLM role (source fix, search/replace). No independent review, no request or token budget.
- Only attempts and events are persisted. Findings, plans and agent activity do not exist.

## I1 Inventory

1. Walk the whole repository through `Workspace` (no symlinks, no `..`, `.git` never read). Respect the root
   `.gitignore` (common patterns: `*`, `**`, `?`, trailing `/`, leading `/`, `!` negation) and always skip
   dependency/build/cache folders (node_modules, vendor, target, dist, build, .venv, **pycache**, .next, ...).
2. Classify every file: source (with language), test, manifest, lockfile, CI, Dockerfile, env, docs,
   config, generated, binary, other.
3. Limits (config): max files, max bytes per file read, total analysis time. When a limit is hit, the
   inventory says so (`truncated`, reason) and coverage is reported, never claimed as complete.
4. Record excluded paths by reason (ignored, dependency dir, binary, oversize, limit) with counts and examples.
5. Detect package managers (npm, pnpm, Yarn, Bun, pip, Poetry, uv, Pipenv, Cargo, Go modules, Maven, Gradle,
   NuGet/.NET) and monorepo tools (npm/pnpm/Yarn workspaces, Turborepo, Nx, Lerna, Cargo workspace, go.work,
   Maven modules, Gradle multi-project), each with its evidence file.
6. Languages and frameworks (Next.js, React, Express, Vite, Vue, Svelte, NestJS, Django, Flask, FastAPI,
   Spring Boot, Actix, Axum, Gin, ASP.NET Core, ...) from manifests, with evidence.

## I2 Architecture map

1. Imports: JS/TS through the TypeScript scanner (`ts.preProcessFile`, comment/string aware); Python, Go, Rust
   (`mod`/`use crate::`), Java with line scanners that skip comments and strings.
2. Resolve internal imports to files (relative paths with extension/index probing, tsconfig `paths`, Python
   packages, Go module path, Rust module tree, Java source roots). Bare imports of workspace packages become
   cross-package edges.
3. Report: modules (top-level directories) with file counts, languages and responsibilities, edges between
   modules, circular dependencies (strongly connected components), entry points, most-imported files,
   test-to-source links, API routes (Next.js app/pages routes, Express, Flask/FastAPI, Gin/net/http, Spring),
   database models (Prisma, SQLAlchemy, Django, TypeORM, Mongoose, JPA), auth-related files.
4. Statically unreferenced source files are reported only when entry points are known, as low confidence.
5. A relative import that resolves to no file (checked case-exactly) is a finding
   (`broken-import`, confidence high) unless the target lies in a gitignored path (then generated, not reported).

## I3 Findings

1. A `Finding` has: fingerprint, category (`bug`, `dependency`, `security`, `secret`, `configuration`,
   `architecture`), severity (critical/high/medium/low/info), confidence (high/medium/low), project/package,
   file and line, evidence (redacted), root cause, reproduction (command or diagnostic), suggested repair,
   `autoRepairSafe`, source (`static-analysis`, `osv`, `baseline`), status (`open`, `fixed`, `not-verified`).
2. Secrets: known token formats, private keys, high-entropy credential assignments, committed `.env` files.
   Values are never stored, logged, sent to the LLM or shown: evidence shows a masked prefix and the length.
   Sandbox log lines and LLM file context are passed through the same redactor.
3. Security patterns (command injection, SQL built from strings, eval, unsafe deserialization, YAML load,
   TLS verification disabled, path traversal from request input) are reported with `confidence: medium`
   and `autoRepairSafe: false`. Authentication/authorization code is never auto-edited.
4. Vulnerable dependencies: exact versions from lockfiles (package-lock, yarn.lock v1, pnpm-lock, poetry.lock,
   uv.lock, Pipfile.lock, pinned requirements, Cargo.lock, go.mod, literal Maven versions) are queried against
   OSV (`api.osv.dev`, read-only query endpoints) through a `VulnerabilityDatabase` port. Disabled with
   `VULN_DB=off`. Failures are reported as "not checked", never as "no vulnerabilities".
5. Configuration: Dockerfile base image without tag or `latest`, end-of-life base images, env variables read
   in code but missing from a committed `.env.example`.
6. Bug patterns with a precise shape only (async callback in `forEach`, Python mutable default arguments,
   bare `except:`), each with confidence. No speculative findings are labelled confirmed.

## I4 Vulnerable dependency repair

1. Issue kind `vulnerable-dependency` (step `static`), one per direct dependency with known advisories.
2. npm and Python (`requirements.txt` pins) strategies raise the dependency to the smallest version that
   fixes every known advisory and stays in the installed major version (exists in the registry). Major
   upgrades are never automatic: the issue stays open as a suggestion for human review.
3. The change goes through the normal transaction: apply, full verification, accept only if the advisory
   is gone and nothing regressed, else roll back.

## I5 Repair plan

1. Pure planner over baseline issues and findings: groups by root cause, orders install → build → test →
   static, then severity, marks `auto-repair`, `human-review` (security, secrets, auth, major upgrades,
   low confidence) or `informational`, records dependencies (build/test items depend on the install item of
   the same project) and conflicts (items touching the same manifest are applied sequentially).
2. The repair loop orders issues with the same function, so the plan and the loop agree.

## I6 Agents

1. Roles: intelligence, bug-hunter, planner (deterministic), developer and reviewer (LLM, only when
   configured), verifier (sandbox). Every run is recorded (`AgentRun`): role, kind
   (`deterministic|llm|sandbox`), status, summary, model, tokens, duration. The UI shows exactly these rows.
2. Reviewer: every AI proposal is reviewed by a separate LLM call with its own system prompt before it is
   applied. Rejection or an invalid/unavailable review drops the proposal (fail closed). Verification still
   decides acceptance; neither agent's claims count as proof.
3. The developer may use search/replace edits or whole-file writes (new files, e.g. regression tests, or
   files up to the size cap). All integrity and path rules apply to both.
4. The developer sees the repository summary, architecture neighbours (importers/imports) of the failing
   file, open findings for that file, and prior attempts.
5. Budgets (config): LLM requests and tokens per job, files modified per job, patch bytes per job.
   Exceeding a budget stops further proposals and is reported.

## I7 Job options

`deepAnalysis` (default on: architecture, security, OSV) and `autoRepair` (default on). With `autoRepair`
off the job analyses and records the baseline but applies nothing.

## I8 Persistence

`RepositoryIntel` (1:1 job: inventory, architecture, coverage, plan, usage), `Finding` (unique per job and
fingerprint, indexed by severity), `AgentRun` (unique per job and seq). The report embeds the same data so
historic downloads stay self-contained.

## I9 UI

Live intelligence panel (languages, frameworks, packages, files scanned, coverage, exclusions, architecture
stats), severity breakdown, finding cards, repair plan, agent activity, and the final report sections. Job
options toggles on the form. No simulated progress: everything shown comes from persisted rows/events.

## Out of scope for this slice (reported as limitations)

- Runtime adapters (install/build/test) for Gradle, .NET and Bun. They are detected and inventoried and
  reported as "detected, not executed".
- LLM-driven repair of security findings. They are reported for human review.
