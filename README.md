# RepoRevive

[![CI](https://github.com/hellcat-xyz/RepoRevive/actions/workflows/ci.yml/badge.svg)](https://github.com/hellcat-xyz/RepoRevive/actions/workflows/ci.yml)

RepoRevive repairs a broken public GitHub repository and shows its evidence. You paste a repository URL. It clones
the repository into a locked-down Docker sandbox, records why install, build or test fail today, applies targeted
fixes one at a time, keeps only the fixes that the sandbox verifies, and gives you a report plus a `git apply`-ready
patch. If you opt in, it opens a **draft** pull request with exactly those verified changes.

RepoRevive works on the repository you give it. It does not search GitHub for abandoned projects.

## Problem

Old projects stop working without anyone touching them. npm 7 made peer-dependency conflicts fatal, Node 17 moved to
OpenSSL 3, `git://` URLs stopped working on GitHub, packages were unpublished, and native modules no longer compile
on current runtimes. Fixing these by hand means rediscovering the failure, guessing a fix, and hoping it does not
break something else. Automated tools that just bump everything to `latest` usually make it worse.

RepoRevive runs the project the way CI would, classifies the failure, tries the least invasive fix first, and
re-runs everything after each change. A fix that does not measurably help is rolled back byte for byte.

## Demonstration

### Screenshots

These are screenshots of the application (production build) showing a real run of
[`request/request`](https://github.com/request/request) at commit `3c0cddc7c8eb60b470e9519da85896ed7ee0081e`.

| Home                                    | Live job                                     | Result                                        |
| --------------------------------------- | -------------------------------------------- | --------------------------------------------- |
| ![Home page](docs/screenshots/home.png) | ![Job in progress](docs/screenshots/job.png) | ![Result report](docs/screenshots/result.png) |

### Walkthrough 1: a real public repository (`request/request`)

Recorded on 2026-12-01 with the default settings (no AI key, patch-only):

| Stage    | What RepoRevive did                                                                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Exhume   | Cloned commit `3c0cddc` (2020-02-11) inside a container                                                                                                                                                      |
| Examine  | Detected Node.js / npm with confidence 0.80 (`package.json`, build/test scripts; no lockfile); 122 files inventoried; flagged committed test private keys and an `oauth_token` literal as human-review items |
| Baseline | `npm install` on `node:22` **failed**: `ERESOLVE`, `karma-tap@3.2.1` wants `karma@1.x \|\| 2.x`, the project uses `karma@^3`                                                                                 |
| Diagnose | `peer-conflict`, with the npm log lines as evidence                                                                                                                                                          |
| Repair   | Added `.npmrc` with `legacy-peer-deps=true` (config change, invasiveness 1); re-ran install in the sandbox: "Now passing: install"; kept as **verified (runtime)**                                           |
| Verify   | Clean reinstall **passed**; `npm test` (offline) **failed**: 1444 of 1471 assertions pass, the rest use the repository's own TLS test certificates, which have expired (`CERT_HAS_EXPIRED`)                  |
| Report   | Health **Partially Revived**, coverage `failing`; the patch adds one file (`.npmrc`) and applies to the original commit with `git apply`                                                                     |

This is an honest partial result: the install problem is fixed and verified, and the test failures are reported as
a remaining issue with a manual follow-up instead of being hidden. A run takes 10 to 20 minutes, mostly
`npm install`. In one of three recorded runs the repair verification's first full install exceeded the default
`INSTALL_TIMEOUT_SECONDS=600`; the fix was still kept on the issue evidence and the final install passed. Set
`INSTALL_TIMEOUT_SECONDS=900` for live demos.

The other examples on the home page, `expressjs/express` (commit `43fca52`) and `bower/bower` (commit `4e0c3c1`),
install cleanly and run their test suites, so there is nothing for the dependency strategies to fix. Express fails
one timing-sensitive test (`test/acceptance/mvc.js`, 2 s timeout; 1289 passing); bower's tests call
`registry.bower.io`, which the offline test sandbox blocks by design. Both end **Unrecoverable** with only a
statically verified CI modernisation. They show the repository intelligence and honest reporting, not a repair.

### Walkthrough 2: the controlled fixture (`demo/peer-conflict-app`)

[`demo/peer-conflict-app`](demo/peer-conflict-app) is a small React 2021-era project that reproduces the same class of
failure deterministically. `tests/integration/demo-fixture.test.ts` runs it through the real pipeline and the real
Docker sandbox and asserts every step:

1. Detected `npm`, runtime `node:22`.
2. Baseline install fails with a real `ERESOLVE` from npm; build and test are blocked.
3. Root cause `peer-conflict` with log evidence.
4. Repair `npmrc-legacy-peer-deps` is applied and verified at runtime.
5. Final install, build and test pass; health `REVIVED`, coverage `full`.
6. The downloaded patch (one new file, `.npmrc`) passes `git apply --check` and applies to a pristine copy.

Run it with `npm run test:docker` (needs Docker and network for `npm install` inside the sandbox). To show it in
the web UI, push the folder to a public repository you own and paste that URL.

## Main features

- **Sandboxed execution**: clone, install, build and test run only in containers with no capabilities, a read-only
  root, a non-root user, resource limits and no network for build and test.
- **Baseline first**: the untouched code is installed, built and tested before anything changes.
- **Deterministic repairs before AI**: config, runtime pins and era-matched version pins are tried first. The
  optional AI strategy runs last and is verified like everything else.
- **Transactional fixes**: every candidate is applied, verified, then kept or rolled back. The patch is built only
  from kept changes.
- **Honest labels**: every change is _verified (runtime)_, _verified (static)_, _reverted_ or _suggested
  (unverified)_. Coverage (`full`, `build-only`, `install-only`, `failing`, `blocked`) is reported next to health.
- **Repository intelligence**: inventory, architecture map, findings with file/line evidence, secrets and
  vulnerability checks, before anything runs.
- **Live progress** over Server-Sent Events with resumable cursors; cancel at any time.
- **Artifacts**: `.patch`, `.json` and `.md` downloads.
- **Optional draft pull request** through a GitHub App, never merged, never on the default branch.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[Next.js pages<br/>job page, terminal, report]
  end
  subgraph Host["Application host (trusted)"]
    API[API routes<br/>zod validation, rate limit, ownership]
    DB[(PostgreSQL<br/>jobs, events, attempts, reports)]
    W[Worker<br/>SKIP LOCKED queue]
    E[Engine<br/>pipeline, diagnosis, strategies,<br/>verification, patch, report]
    I[Repository intelligence<br/>read-only via Workspace guard]
    P[Publisher<br/>policy, GitHub Git Data API]
  end
  subgraph Sandbox["Docker sandbox (untrusted code)"]
    C1[clone]
    C2[install<br/>network on]
    C3[build / test<br/>network none]
  end
  REG[(npm, PyPI, crates.io,<br/>Go proxy, Maven Central,<br/>OSV - read-only)]
  GH[(GitHub API)]
  LLM[(Optional LLM API)]

  UI -- REST + SSE --> API
  API --> DB
  W --> DB
  W --> E
  E --> I
  E -- argv only, allow-listed env --> Sandbox
  E -- GET --> REG
  E -. optional .-> LLM
  W --> P
  P -- owner's token, draft PR only --> GH
```

The engine (`src/engine`) is framework-free TypeScript that depends only on ports (`Sandbox`, `EventSink`,
`PackageRegistry`, `LlmClient`, `GitHubApi`). Next.js, Prisma and Docker live at the edges, so the whole pipeline is
tested against a scripted `FakeSandbox` without containers or network.

```
src/app          Next.js pages and API routes (REST, SSE, downloads)
src/components   UI (graveyard scene, ECG monitor, terminal, report)
src/engine       core/ (state machine, workspace, patch, verification, images, coverage), intel/, ecosystems/,
                 publish/, ci/, llm/, pipeline.ts, report.ts
src/sandbox      DockerSandbox
src/server       config, Prisma, job queue, event sink, GitHub OAuth/crypto/sessions, publications, downloads
src/worker       worker process
demo/            controlled demonstration fixture
e2e/             Playwright browser tests and recorded fixtures
.kiro/           specs, steering and hooks used to build the project
```

## Recovery workflow

| Stage    | What happens                                                                                            | Observable outcome                     |
| -------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Exhume   | `git clone --depth 1` inside a container                                                                | commit SHA and date                    |
| Examine  | inventory, architecture map, findings (secrets, security, OSV); ecosystem detection with confidence     | intelligence panel, detected project   |
| Baseline | install → build → test on the untouched code                                                            | baseline results, heartbeat            |
| Diagnose | logs classified into issues with stable fingerprints and evidence; repair plan                          | cause of death, plan                   |
| Repair   | one fix at a time, least invasive first; verify; keep or roll back                                      | attempts with reason for each decision |
| Verify   | static CI modernisation, then a clean reinstall and final run (plus type check, lint, vet when defined) | before/after table, coverage           |
| Report   | report (JSON and Markdown) and a patch of accepted fixes only                                           | downloads, diff preview                |

**Acceptance rule** (`src/engine/core/verification.ts`): a fix is kept only if no previously passing step regresses
**and** either a failing step now passes, or the targeted issue disappears without the failure moving to an earlier
step. Rejected fixes are rolled back byte for byte. Health is `REVIVED` only when the final clean verification passes
every required step.

### Why deterministic repairs come before AI

A deterministic strategy (an `.npmrc` setting, a runtime pin, a version that was current when the repository was
last committed) is small, explainable and repeatable: the same input produces the same patch. It touches config, not
code. AI edits can change behaviour in ways tests may not catch, cost money, and differ between runs. So the AI
strategy runs only after every deterministic one has been tried, only when `LLM_API_KEY` is set, and its proposals
go through the same sandbox verification. Edits that remove tests, add skips, add `|| true`, or touch lockfiles,
workflows or credentials are rejected before they run.

## Supported ecosystems

| Ecosystem | Detected from                                                                              | Package managers                    | Install / build / test in the sandbox                                            | Image                                    |
| --------- | ------------------------------------------------------------------------------------------ | ----------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------- |
| Node.js   | `package.json`                                                                             | npm, pnpm, Yarn (Classic and Berry) | `npm ci` or the manager's frozen install; `run build`; `run test`                | `node:<major>`                           |
| Python    | `pyproject.toml`, `requirements*.txt`, `setup.py/cfg`, `Pipfile`, `poetry.lock`, `uv.lock` | pip, Poetry, uv, Pipenv             | venv + install; `compileall` (byte-compile check); `pytest` or `unittest`        | `python:3.<minor>-slim`                  |
| Rust      | `Cargo.toml`, `Cargo.lock`, `rust-toolchain[.toml]`                                        | Cargo (workspaces)                  | `cargo fetch`; `cargo check --workspace --all-targets`; `cargo test --workspace` | `rust:1.<minor>-slim`                    |
| Go        | `go.mod`, `go.sum`, `go.work`                                                              | Go modules                          | `go mod download`; `go build ./...`; `go test ./...`                             | `golang:1.<minor>`                       |
| Java      | `pom.xml`                                                                                  | Maven                               | `dependency:go-offline`; `test-compile`; `test`                                  | `maven:3.9-eclipse-temurin-<8,11,17,21>` |
| Static    | `index.html` (or any root `*.html`) with no manifest                                       | none                                | nothing is run; local references in HTML/CSS are checked                         | none                                     |

Gradle, .NET and Bun projects are detected and analysed by the intelligence stage but not executed; the report lists
them under "detected but not executed". Detection is scored (confidence 0..1, shown on the job page and in the
report); if two ecosystems score close together the job reports the ambiguity and uses the higher-ranked one.

**Multi-project repositories** (for example MERN `client/` and `server/`) are verified project by project, each in
its own sandbox runs with its own runtime and repair budget (`MAX_SUBPROJECTS`, default 4). One patch covers all of
them. npm/Yarn/pnpm, Cargo and Go workspaces count as one project.

### Deterministic strategies

| Ecosystem | Strategies (tried in order of invasiveness)                                                                                                                                                                                                                                            |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js   | `.npmrc` `legacy-peer-deps`, `git://` → `git+https://`, era-matched Node pin (`.nvmrc`), lockfile regeneration, era-matched version pins, missing dependencies, `@types` pins, `node-sass` → `sass`, broken upstream downloads pinned to an existing commit, CI modernisation (static) |
| Python    | unavailable versions re-pinned (PyPI), resolver conflicts relaxed, lockfile regeneration (Poetry/uv/Pipenv), `.python-version` pin, missing dependencies, pytest `pythonpath`, `collections` ABC rewrite                                                                               |
| Rust      | missing/yanked crates re-pinned (crates.io), toolchain pin, `Cargo.lock` regeneration, nonexistent features removed, missing crates added                                                                                                                                              |
| Go        | `go mod tidy`, unavailable module versions re-pinned (Go proxy), `.go-version` pin. Checksum mismatches are never auto-fixed                                                                                                                                                           |
| Java      | `http://` repositories upgraded to https, unavailable artifact versions re-pinned (Maven Central), `.java-version` pin                                                                                                                                                                 |
| Security  | vulnerable direct npm dependencies and pinned Python requirements upgraded within the same major version (OSV advisories)                                                                                                                                                              |
| All       | optional AI source repair, reviewed by a separate AI call, verified in the sandbox                                                                                                                                                                                                     |

"Era-matched" means the newest version published before the repository's last commit, so fixes match the code's age
instead of jumping to `latest`. Nothing here is guaranteed to fix a given repository.

## Repository intelligence

Before anything runs, RepoRevive analyses the repository on the host, read-only, through the same `Workspace` guard
that refuses symlinks and `..`. Repository code is never executed outside the sandbox.

- **Inventory**: every file classified (source, test, manifest, lockfile, CI, Dockerfile, env, docs, generated,
  binary); `.gitignore` respected; package managers, monorepo tools and frameworks detected with the proving file.
- **Architecture map**: imports for JS/TS (TypeScript scanner), Python, Go, Rust and Java/Kotlin resolved to files
  (tsconfig `paths`, `package.json` `main`, Python packages, Go module paths, Rust module tree): modules, cycles, entry
  points, most-imported files, HTTP routes and data models.
- **Findings** with severity, confidence, file and line, redacted evidence, root cause and whether an automatic
  repair is safe: broken relative imports, secrets (token formats, private keys, high-entropy assignments, committed
  `.env`), risky patterns (shell or SQL built from strings, `eval`, unsafe deserialisation, disabled TLS checks),
  vulnerable dependencies from exact lockfile versions via [OSV](https://osv.dev), unpinned or end-of-life Docker base
  images, undocumented env variables, and a few narrow bug patterns.
- **Coverage and limitations** are reported, never assumed: files seen and analysed, what was skipped and why, and
  whether the vulnerability check ran (`checked`, `failed`, `disabled`, `no-lockfile-versions`).
- **Repair plan** orders issues and findings and marks each `automatic`, `AI-assisted`, `human review` or
  `informational`. Security, secrets and authentication code are always human review and never auto-edited.

Static rules are pattern based, not data-flow analysis. No finding is not proof of safety.

## Security architecture

**Threat model.** The cloned repository is hostile. Its install scripts, build and tests may try to read host
secrets, reach the network, escape the container, plant symlinks for the host to follow, or rewrite files so a
broken project looks fixed.

| Boundary         | Enforcement                                                                                                                                                                                  | Tested by                                                                       |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Container        | `--cap-drop ALL`, `no-new-privileges`, `--read-only` root, tmpfs `/tmp`, non-root `--user`, `--memory`/`--cpus`/`--pids-limit`, `--ipc none`, no Docker socket, image allow-list             | `tests/unit/sandbox-args.test.ts`, `tests/integration/sandbox-security.test.ts` |
| Network          | network only for clone and install; build and test run with `--network none` (`SANDBOX_NETWORK_FOR_BUILD` opts in)                                                                           | both of the above, `tests/integration/docker.test.ts`                           |
| Secrets          | sandbox env is an allow-list; names like `*TOKEN*`, `*SECRET*`, `*PASSWORD*`, `*API_KEY*`, `GITHUB_*`, `DATABASE_URL` are refused; secrets in logs, reports, AI context and PRs are redacted | `tests/pipeline/sandbox-boundary.test.ts`, `tests/unit/intel-security.test.ts`  |
| Host file access | all host reads/writes go through `Workspace`: no absolute paths, no `..`, no symlinks anywhere on the path, size caps; the host never runs `git` on a clone                                  | `tests/property/workspace.test.ts`, `sandbox-security.test.ts`                  |
| Tampering        | manifests are restored after every sandbox command; the patch is built only from engine-tracked edits, so files changed by scripts never reach it                                            | `tests/pipeline/sandbox-boundary.test.ts`                                       |
| Lifetime         | every command has a timeout that kills the container; cancel kills running containers within seconds; containers are labelled `reporevive.job=<id>` and reaped                               | `sandbox-security.test.ts`                                                      |
| API              | strict `https://github.com/<owner>/<repo>` parser, zod bodies, per-IP rate limit, owned jobs return 404 to others, Origin check on mutations                                                 | `tests/unit/github.test.ts`, `tests/unit/authorization.test.ts`, `e2e/`         |
| Publishing       | see below                                                                                                                                                                                    | `tests/unit/publisher.test.ts`, `github-rest.test.ts`, `github-auth.test.ts`    |

The worker needs Docker access, which is root-equivalent on Linux. Run it on a dedicated host or VM.

## GitHub draft pull requests

Patch only is the default and needs no GitHub configuration. Publishing is chosen per job by the signed-in owner:

| Mode            | Behaviour                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------- |
| Patch only      | Download the patch and report. Nothing touches GitHub.                                            |
| Review, then PR | After verification the diff is shown; a draft PR is created only after you click _Approve_.       |
| Automatic PR    | You opt in when starting the job; a draft PR is opened when the result passes the publish policy. |

A privileged step in the worker (never the sandbox) uses the owner's encrypted GitHub App user token (AES-256-GCM,
bound to the user id) and the Git Data API. It checks that the base branch still points at the verified commit
(otherwise it stops with a _drift_ message), creates `reporevive/fix-<job>`, commits exactly the accepted file
changes and opens a **draft** PR. One publication row per job, a deterministic branch name and remote reconciliation
mean a retry or worker restart reuses the existing branch and PR instead of creating a duplicate. Policy requires a
verified `REVIVED` result (partial results need a separate opt-in), at least one publishable file, and the job owner.
Workflow files, binaries, symlinks and submodule changes are not published. There is no code path that merges,
approves, force-pushes or writes to the default branch.

## Installation

Requirements:

| Needed for                     | Requirement                                                |
| ------------------------------ | ---------------------------------------------------------- |
| Web UI and API                 | Node.js 20.9+ and PostgreSQL 14+                           |
| Running resurrections          | the worker, plus a running Docker daemon reachable by it   |
| AI source repair (optional)    | `LLM_API_KEY` for an OpenAI-compatible API                 |
| Draft pull requests (optional) | a GitHub App and the five `GITHUB_APP_*`/session variables |

```bash
npm ci
cp .env.example .env            # DATABASE_URL points at the compose database on 127.0.0.1:55432
docker compose up -d db         # or use any PostgreSQL and adjust DATABASE_URL
npm run db:deploy               # apply migrations
npm run build && npm start      # web UI on http://localhost:3000   (or: npm run dev)
npm run worker                  # second terminal: the sandbox worker (needs Docker)
```

The first resurrection of each ecosystem pulls its runtime image, which takes a few minutes once. Without a running
worker, jobs stay queued and the job page says so.

**GitHub App (optional).** Create one under Settings → Developer settings → GitHub Apps:

1. Callback URL `<APP_BASE_URL>/api/github/callback`; enable _Request user authorization (OAuth) during installation_
   and keep _Expire user authorization tokens_ on. Webhooks can stay off.
2. Repository permissions: _Contents: Read and write_, _Pull requests: Read and write_, _Metadata: Read-only_. For the
   fork path also _Administration: write_. Do **not** grant _Workflows_.
3. Generate a client secret, set the variables below, restart web and worker, and install the app on the
   repositories you want to publish to.

**OAuth App mode (fully automatic PRs to third-party repos).** A GitHub App token only works where the app is installed, so it cannot fork or open a PR on someone else's repository. To publish automatically to any public repo, create an OAuth App instead (Settings, Developer settings, OAuth Apps) with callback URL `<APP_BASE_URL>/api/github/callback`. Put its client id and secret in `GITHUB_APP_CLIENT_ID` / `GITHUB_APP_CLIENT_SECRET` and set `GITHUB_OAUTH_SCOPE=public_repo`. Sign out and back in so the new scope is granted. PRs are still drafts from a new branch.

## Environment configuration

All configuration is validated in `src/server/config.ts`; `.env.example` lists every variable with its default.

| Variable                                                                                                                        | Purpose                                                               |
| ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `DATABASE_URL`                                                                                                                  | PostgreSQL connection (required)                                      |
| `REPOREVIVE_DATA_DIR`                                                                                                           | per-job workspaces; must be bind-mountable by Docker                  |
| `WORKER_CONCURRENCY`, `JOB_TIMEOUT_MINUTES`                                                                                     | worker parallelism and wall-clock budget per job                      |
| `MAX_REPAIR_ATTEMPTS`, `MAX_SUBPROJECTS`                                                                                        | repair and project budgets                                            |
| `SANDBOX_MEMORY`, `SANDBOX_CPUS`, `SANDBOX_PIDS_LIMIT`                                                                          | container limits                                                      |
| `CLONE/INSTALL/BUILD/TEST_TIMEOUT_SECONDS`                                                                                      | per-command timeouts                                                  |
| `SANDBOX_NETWORK_FOR_BUILD`                                                                                                     | give build/test network (default `false`)                             |
| `MAX_REPO_SIZE_MB`, `RATE_LIMIT_PER_MINUTE`                                                                                     | input limits                                                          |
| `GITHUB_TOKEN`                                                                                                                  | optional, raises GitHub API rate limits for read-only lookups         |
| `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`, `LLM_MAX_*`                                                                         | optional AI strategy and its budgets                                  |
| `MAX_FILES_MODIFIED`, `MAX_PATCH_KB`                                                                                            | change budgets                                                        |
| `ANALYSIS_*`, `VULN_DB`                                                                                                         | intelligence limits; `VULN_DB=off` disables OSV lookups               |
| `RUNTIME_VERIFICATION`, `RUNTIME_STARTUP_SECONDS`                                                                               | optional offline HTTP probe of Node apps with a `start` script        |
| `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_SLUG`, `GITHUB_OAUTH_SCOPE`, `APP_BASE_URL`, `SESSION_SECRET`, `TOKEN_ENCRYPTION_KEY` | GitHub App publishing; all or none (a partial set is a startup error) |

Secrets come from the environment only. They are never logged, never sent to sandboxes and never shown in reports.

## Testing

| Command                                                                    | What it covers                                                                                                    | Needs                                        |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `npm test`                                                                 | unit, fast-check property tests, `FakeSandbox` pipeline tests, artifact tests with real `git apply`               | Node, git                                    |
| `REPOREVIVE_DB_TESTS=1 npx vitest run tests/integration/db.test.ts`        | job queue (`SKIP LOCKED`), recovery, ordered events, persisted reports                                            | PostgreSQL                                   |
| `npm run test:docker`                                                      | real containers: restrictions, network isolation, hostile scripts, cleanup, every runtime image, the demo fixture | Docker, network                              |
| `npm run build && npm run test:e2e`                                        | Playwright browser tests (desktop and mobile)                                                                     | Chromium (`npx playwright install chromium`) |
| `REPOREVIVE_GITHUB_LIVE_TESTS=1 ... tests/integration/github-live.test.ts` | creates a real draft PR in a repository you own                                                                   | GitHub App token                             |

What each layer proves:

- **Pipeline and property tests** use a scripted `FakeSandbox` world. They prove the engine's decisions (diagnosis,
  acceptance, rollback, patch, report) on realistic logs, not that a real repository builds.
- **Docker tests** run real npm and real containers. They prove the sandbox restrictions and that the demo fixture
  is genuinely repaired.
- **Browser tests** replay a recorded real run (`e2e/fixtures/request-request`, see its `SOURCE.md`) through mocked
  API routes. They prove the pages show real engine output correctly; they do not exercise the engine. One test calls
  the real server's URL validation without mocks.

Lint and formatting: `npm run typecheck`, `npm run lint`, `npm run format:check`. CI runs all of the above except
the Docker suite (push to `main` only) and the live GitHub test. The browser suite builds into `.next-e2e`
(`NEXT_DIST_DIR`) so it never clashes with a running `next dev`; `scripts/record-e2e-fixture.mjs` re-records its
fixture from any finished job, and `scripts/capture-screenshots.mjs` regenerates the README screenshots.

## Limitations and roadmap

- Public GitHub repositories only; private repositories fail fast with a clear message.
- Tests that need network, databases or other services fail in the sandbox by design (no service containers).
- Projects that need system libraries (OpenSSL headers, libpq) cannot be fixed: images are not customised.
- Python, Rust, Go and Maven repairs are covered by scripted-sandbox tests and real-image smoke tests, not by
  end-to-end repairs of real public repositories.
- Maven offline test runs can fail when Surefire providers were not pre-fetched. Gradle, .NET and Bun are analysed
  but not executed.
- Static rules are pattern based; automatic security fixes are limited to same-major upgrades of direct npm
  dependencies and pinned `requirements*.txt` entries.
- CI fixes are verified statically; GitHub Actions is not executed.
- The AI developer and reviewer are only as good as the configured model; neither counts as verification.
- Fork publication depends on the GitHub App's permissions and installation; confirm it with the live test.
- The runtime probe covers Node.js apps only and sends unauthenticated GET requests.

Roadmap: a Gradle adapter, service containers for integration tests, per-workspace reporting for JS and Rust
workspaces, and runtime probes for Python, Go and Java apps.

### Troubleshooting

- _Jobs stay queued_: start `npm run worker` and make sure Docker is running.
- _`column ... does not exist`_: migrations were not applied; run `npm run db:deploy`.
- `EPERM ... query_engine-windows.dll.node` during `prisma generate`: stop the web server and worker, then retry.
- _Vulnerability check: failed_: `api.osv.dev` was unreachable; dependencies were **not** checked. `VULN_DB=off` skips it.
- _GitHub integration is not configured_: set all GitHub App variables and restart.
- _Base branch moved_: the repository changed during the run; start a new resurrection.

## License

[MIT](LICENSE)
