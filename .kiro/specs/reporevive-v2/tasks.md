# RepoRevive V2 — Tasks

Legend: `[x]` implemented and covered by automated tests that ran green in the authoring environment (no Docker daemon,
no PostgreSQL, no GitHub App). `[~]` implemented, but the part that needs Docker / PostgreSQL / a real GitHub App was
not executed (opt-in tests exist). `[ ]` not done.

## Phase 1: Specs

- [x] 1.1 Inspect codebase, record limitations (requirements.md)
- [x] 1.2 Specs, steering (`v2-ecosystems-and-publishing.md`, product/security/architecture updates), hook `v2-spec-sync`

## Phase 2: Generic engine

- [x] 2.1 `core/images.ts` allow-list + property tests (`tests/property/images-and-coverage.test.ts`)
- [x] 2.2 `core/command.ts` validated argv and shell-safe values
- [x] 2.3 `RuntimeSelection.family/version`; DockerSandbox uses allow-list, per-family cache env, forbidden env names
- [x] 2.4 Ecosystem `detection()` with confidence, ranked registry with ambiguity, `sandboxEnv`, per-ecosystem registries
- [x] 2.5 `core/coverage.ts` (build-only / full / failing...) in report and markdown
- [x] 2.6 New issue kinds with explanations

## Phase 3: Python

- [x] 3.1 detect/analyze/runtime/plan (pip, Poetry, uv, Pipenv)
- [x] 3.2 diagnosis; 3.3 strategies; 3.4 fixtures + pipeline tests (`tests/pipeline/python.test.ts`)
- [~] 3.5 Real-container run of the generated install scripts (Poetry/uv/Pipenv paths especially)

## Phase 4: Rust

- [x] 4.1-4.4 detect/analyze/runtime/plan/diagnose/strategies/fixtures (`tests/pipeline/rust.test.ts`)
- [~] 4.5 Real-container `cargo` runs

## Phase 5: GitHub authentication

- [x] 5.1 Prisma schema + migration `20261115000000_v2_ecosystems_github` (generated with `prisma migrate diff`)
- [~] 5.1b Migration applied to a real PostgreSQL (CI `database` job does this; not run locally)
- [x] 5.2 AES-256-GCM token storage; 5.3 OAuth state; 5.4 signed sessions; 5.5 routes; 5.6 ownership checks
- [~] 5.7 Full OAuth round trip against github.com

## Phase 6: Publishing

- [x] 6.1 state machine; 6.2 policy; 6.3 changes to tree entries; 6.4 PR body; 6.5 REST client; 6.6 publisher
- [x] 6.7 Prisma store, worker loop, approval/retry/cancel routes, SSE hold-open for automatic PRs
- [x] 6.8 tests incl. properties (`tests/unit/publisher.test.ts`, `github-rest.test.ts`, `authorization.test.ts`)
- [~] 6.9 Live PR creation (`tests/integration/github-live.test.ts`, opt-in, needs a test repo and token)
- [~] 6.10 Fork flow against GitHub (cross-repo commit parents rely on the shared fork object store)

## Phase 7: UI

- [x] 7.1 ecosystem chips, publishing modes, GitHub connect; 7.2 `EcosystemPanel`; 7.3 `PublicationPanel`
- [x] 7.4 Browser verification: Playwright (`e2e/`, desktop and mobile) replays a recorded real run through mocked
      API routes; one test hits the real server's URL validation. Result page shows detection confidence, coverage,
      files in the patch and log evidence for root causes.

## Phase 8: Additional ecosystems

- [x] 8.1 Go (`tests/pipeline/go.test.ts`)
- [x] 8.2 Maven (`tests/pipeline/maven.test.ts`)
- [x] 8.3 pnpm / Yarn plan and detection (`tests/property/ecosystem-isolation.test.ts`)
- [ ] 8.4 Gradle adapter (not started; not advertised)
- [ ] 8.5 Per-workspace verification reporting for JS/Rust workspaces

## Phase 9: Hardening

- [x] 9.1 CI workflow; 9.2 README, `.env.example`; 9.3 tests, typecheck, lint, prettier, `next build`
- [x] 9.4 Opt-in Docker tests run on a machine with Docker (`npm run test:docker`); live GitHub test still opt-in
- [x] 9.5 Manifest protection (R2.5), immediate cancel with container kill (R2.6), wider env deny-list (R2.7):
      `tests/unit/sandbox-args.test.ts`, `tests/pipeline/sandbox-boundary.test.ts`, `tests/integration/sandbox-security.test.ts`
- [x] 9.6 Downloadable artifacts: served bytes applied with real `git apply` (`tests/integration/artifacts.test.ts`);
      binary content refused before a candidate is applied
- [x] 9.7 Controlled demo fixture `demo/peer-conflict-app` verified end to end in real Docker
      (`tests/integration/demo-fixture.test.ts`)

## Phase 10: Static sites and multi-project repositories

- [x] 10.1 Multi-project repositories (MERN, monorepo folders): see `.kiro/specs/reporevive-monorepo`
- [x] 10.2 Static site ecosystem: references scan, case-fix strategy, `VERIFIED_STATIC` labelling, tests, README and UI chip
- [x] Vulnerable dependency strategies for npm and Python requirements (R10)
- [x] PR body: repository analysis and findings section (R9 Pull request content, item 2)
- [x] npm letter-case import repair (R11.1)
- [x] Advertise Go and Java in the UI to match the README and the registered adapters (R11.2)
- [x] Ecosystem hooks for additional checks and runtime start (R11.3)
- [x] PR body: additional checks and runtime probe results in the Verification section (R11.4)
