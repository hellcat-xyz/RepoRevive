# RepoRevive

[![CI](https://github.com/hellcat-xyz/RepoRevive/actions/workflows/ci.yml/badge.svg)](https://github.com/hellcat-xyz/RepoRevive/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Repository recovery with isolated execution and verified repairs.

RepoRevive takes a public GitHub repository that no longer installs, builds or passes its tests, and tries to make it
work again. It runs the project inside a locked-down Docker container and records how it fails. It then applies small,
targeted fixes one at a time and keeps a fix only when re-running the project shows that it helped. The output is a
report and a `git apply`-ready patch. If you sign in with GitHub and opt in, it can also open a **draft** pull request
containing exactly the verified changes.

RepoRevive works on the repository you give it. It does not search GitHub for abandoned projects.

**Kiroween 2026 judges:** follow [JUDGES.md](JUDGES.md) to install release `v1.0.0-kiroween` from scratch and run
the controlled demonstration. It needs no API keys and no GitHub sign-in.

## Screenshots

These screenshots show a real run of [`request/request`](https://github.com/request/request) at commit `3c0cddc` on a
production build.

| Home                                                   | Recovery job                                                                                 | Report                                                                 |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| ![Home page with URL input](docs/screenshots/home.png) | ![Job in the repair stage](docs/screenshots/job.png)                                         | ![Final report for request/request](docs/screenshots/result.png)       |
| Submit a public GitHub URL and choose job options.     | Stage progress, repository intelligence and the detected project while the job is repairing. | The final report: health, coverage, kept fixes and artifact downloads. |

## The problem

A project can stop working without anyone changing a line of it, because the ecosystem around it moves on:

- **Dependency resolution changes.** npm 7 made peer-dependency conflicts fatal (`ERESOLVE`), and pip's resolver became strict.
- **Versions disappear.** Pinned packages, crates or Maven artifacts get yanked or unpublished. `git://` dependency URLs stopped working on GitHub.
- **Runtimes move.** Node 17 switched to OpenSSL 3, Python 3.10 removed the `collections` ABC aliases, and native modules such as `node-sass` no longer compile on current toolchains.
- **Builds and tests break.** Imports that only resolved on a case-insensitive filesystem fail, a lockfile drifts from its manifest, or the CI configuration targets retired runners and action versions.

Fixing this by hand means rediscovering each failure, guessing at a fix, and checking that the fix did not break
something else. Bumping every dependency to `latest` usually swaps one set of failures for another.

## How RepoRevive works

1. **Submission.** You paste a `github.com/<owner>/<repo>` URL. The server canonicalises it and asks the GitHub API
   whether the repository is public and within the size limit before creating a job.
2. **Clone.** A worker claims the job and runs `git clone --depth 1` inside a sandbox container.
3. **Inspection.** On the host, RepoRevive reads the clone without running anything. It builds a file inventory and
   an import graph, then runs static rules, a secret scan and optional OSV vulnerability lookups.
4. **Ecosystem detection.** Each ecosystem adapter scores the repository. Companion folders such as `client/` and
   `server/` become separate projects.
5. **Baseline.** Install, build and test run on the untouched code, followed by type check, lint or `go vet` where
   the project defines them.
6. **Failure analysis.** Log output is classified into issues with stable fingerprints and log evidence, for example
   `peer-conflict`, `missing-version`, `openssl-legacy` or `toolchain-mismatch`.
7. **Repair proposal.** For each issue, strategies are tried from least to most invasive: configuration, then runtime
   pins, then dependency pins, then replacements. If an LLM is configured, a source edit comes last.
8. **Isolated repair execution.** The candidate edit is applied and the affected steps run again in the sandbox.
9. **Verification.** `decideAcceptance` compares the new run with the previous one. Rejected edits are rolled back.
   After the repair loop, a clean reinstall and final run determine the health.
10. **Patch and report.** The patch is generated in TypeScript from the edits the engine kept. The report is available
    as JSON and Markdown.
11. **Draft PR (optional).** If the job owner chose a PR mode and the result passes the publish policy, the worker
    commits the kept changes to a new branch and opens a draft pull request.

The acceptance rule (`src/engine/core/verification.ts`) keeps a fix only if both of these hold:

- No step that was passing before the fix stops passing.
- Either a failing step now passes, or the targeted issue is gone and the remaining failure has not moved to an
  earlier step.

Anything else is rolled back. Health is `REVIVED` only when the final clean verification passes every required step.
A generated fix, deterministic or from the LLM, counts for nothing until the sandbox run supports it.

```mermaid
flowchart TD
  A[Submit GitHub URL] --> B[Pre-check: public repo, size limit]
  B --> C[Clone in sandbox]
  C --> D[Inspect on host, read-only]
  D --> E[Detect ecosystems and projects]
  E --> F[Baseline: install, build, test, checks]
  F --> G{Failures?}
  G -- no --> J
  G -- yes --> H[Diagnose issues]
  H --> I[Next strategy for next issue]
  I --> K[Apply edit, re-run in sandbox]
  K --> L{decideAcceptance}
  L -- keep --> M[Record as verified]
  L -- reject --> N[Roll back edit]
  M --> O{Issues left and budget left?}
  N --> O
  O -- yes --> I
  O -- no --> J[Clean reinstall and final verification]
  J --> P[Health, coverage, report, patch]
  P --> Q{PR mode and policy passes?}
  Q -- yes --> R[Draft PR on a new branch]
  Q -- no --> S[Patch and report only]
```

## Features

### Repository analysis

- **Ecosystem detection.** Each adapter reports a confidence score, and close scores are reported as ambiguous.
- **Projects and workspaces.** Companion folders such as `client/` and `server/` are verified as separate projects,
  each with its own runtime and repair budget. npm, Yarn and pnpm workspaces, Cargo workspaces, `go.work` and
  multi-module Maven builds each count as one project.
- **Inventory.** Every file is classified (source, test, manifest, lockfile, CI, Dockerfile, docs, generated, binary),
  and `.gitignore` is respected. Package managers, monorepo tools and frameworks are recorded with the file that
  proves them.
- **Import graph.** Imports are resolved for JS/TS, Python, Go, Rust and Java/Kotlin. The result shows modules,
  cycles, entry points, HTTP routes and data models.
- **Static findings.** Each finding has a severity, file, line and redacted evidence. The checks cover:
  - broken relative imports, and missing named exports in JS/TS
  - committed secrets and `.env` files
  - risky patterns such as string-built shell or SQL commands, `eval` and disabled TLS checks
  - unpinned or end-of-life Docker base images
  - a few narrow bug patterns
- **Vulnerability lookups.** Exact lockfile versions are checked against [OSV](https://osv.dev) for npm, PyPI,
  crates.io, Go and Maven.

### Recovery engine

- **Deterministic strategies first.** These are config changes, runtime pins and era-matched version pins. They are
  listed per ecosystem below.
- **Era-matched pins.** When a version must be pinned, RepoRevive picks the newest release published before the
  repository's last commit, rather than `latest`.
- **Optional LLM-assisted repair.** This uses any OpenAI-compatible chat completions API and runs only when
  `LLM_API_KEY` is set. A second call to the same model reviews each proposal, and the proposal is refused unless the
  reviewer approves it as not high-risk.
- **LLM edit guards.** Edits are rejected before they run if they skip or delete tests, remove assertions or
  `package.json` scripts, or add `|| true` or `exit 0`. Edits that touch lockfiles, CI files, credential files,
  `node_modules` or `.git` are also rejected.
- **Transactional repairs.** The engine applies, verifies, then keeps or rolls back each fix. An exception during
  verification also rolls back. Each distinct proposal is tried at most once, and attempts are bounded by
  `MAX_REPAIR_ATTEMPTS`.
- **Change budgets.** `MAX_FILES_MODIFIED`, `MAX_PATCH_KB` and per-job LLM request and token limits apply.

### Execution and security

- **Docker sandbox.** Every command that touches repository content runs in a container with no capabilities, a
  read-only root, a non-root user and resource limits. Build and test run with no network.
- **Manifest restoration.** Manifests are restored after each verification command, and only engine-tracked edits can
  reach the patch.
- **Cleanup.** Per-job workspaces are removed after every outcome, and labelled containers are reaped on cancel, at
  job end and on worker shutdown.
- **Credentials.** Secrets stay on the host, and secret-like values are redacted from logs, findings, LLM context and
  PR text.

See [Security](#security) for the details and the gaps.

### Reports and GitHub

- **Labels.** Every attempt is labelled `VERIFIED` (runtime), `VERIFIED_STATIC`, `REVERTED`, `SUGGESTED` (unverified)
  or `ERROR`. Only verified changes reach the patch.
- **Health and coverage.** Health is `REVIVED`, `PARTIALLY_REVIVED` or `UNRECOVERABLE`. It is reported alongside
  coverage (`full`, `build-only`, `install-only`, `failing`, `blocked`, `none`), so a project without tests is never
  shown as fully tested.
- **Downloads.** `.patch`, `report.json` and `report.md`.
- **Live progress.** Progress streams over Server-Sent Events with resumable cursors, and a job can be cancelled at
  any time.
- **Draft pull requests.** These are optional and come in two modes: _Review, then PR_ and _Automatic PR_.

## Supported ecosystems

Support is not equally mature across ecosystems. Only Node.js has a repair that is exercised end to end in real
containers.

| Ecosystem | Detected from                                                                              | Package managers                    | Sandbox commands (install / build / test)                                                            | Extra checks     | Evidence of repairs                                                                        |
| --------- | ------------------------------------------------------------------------------------------ | ----------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------ |
| Node.js   | `package.json`                                                                             | npm, pnpm, Yarn (Classic and Berry) | `npm ci` or the manager's frozen install; `run build` if defined; `test`                             | type check, lint | Real Docker repair test (`demo/peer-conflict-app`) and a recorded run of `request/request` |
| Python    | `pyproject.toml`, `setup.py/cfg`, `requirements*.txt`, `Pipfile`, `poetry.lock`, `uv.lock` | pip, Poetry, uv, Pipenv             | venv and install; `compileall`; `pytest` or `unittest`                                               | none             | Scripted-sandbox pipeline tests; image smoke test                                          |
| Rust      | `Cargo.toml`, `Cargo.lock`, `rust-toolchain[.toml]`                                        | Cargo                               | `cargo fetch`; `cargo check --workspace --all-targets --offline`; `cargo test --workspace --offline` | none             | Scripted-sandbox pipeline tests; image smoke test                                          |
| Go        | `go.mod`, `go.sum`, `go.work`                                                              | Go modules                          | `go mod download`; `go build ./...`; `go test ./...`                                                 | `go vet`         | Scripted-sandbox pipeline tests; image smoke test                                          |
| Java      | `pom.xml`                                                                                  | Maven                               | `dependency:go-offline`; offline `test-compile`; offline `test`                                      | none             | Scripted-sandbox pipeline tests; image smoke test                                          |
| Static    | `index.html` or another root `*.html`, with no manifest                                    | none                                | nothing is executed; local references in HTML and CSS are checked                                    | none             | Scripted-sandbox pipeline tests                                                            |

Gradle, .NET (NuGet) and Bun projects are recognised by the inventory but have no install/build/test adapter. The
job log, the UI and any PR body list them as "detected but not executed".

Runtime images come only from an allow-list in `src/engine/core/images.ts`:

- `node:<major>`
- `python:3.<minor>-slim`
- `rust:1.<minor>-slim`
- `golang:1.<minor>`
- `maven:3.9-eclipse-temurin-{8,11,17,21}`

The version is chosen from files such as `.nvmrc`, `engines`, `requires-python`, `rust-toolchain` or the `go`
directive.

### Deterministic strategies

The table lists strategies in order of invasiveness (1 is the least invasive). Strategies marked with † query a
package registry and choose an era-matched version.

| Ecosystem | Strategies                                                                                                                                                                                                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js   | `.npmrc` `legacy-peer-deps` (1), `git://` → `git+https://` (1), import path letter-case fix (1), broken upstream download pinned to an existing commit (2), Node version pin in `.nvmrc` (2), npm lockfile regeneration (3), missing version re-pin† (3), missing dependency added† (3), `@types` pin† (3), `node-sass` → `sass`† (4) |
| Python    | lockfile regeneration for Poetry, uv and Pipenv (1), pytest `pythonpath` (1), `.python-version` pin (2), unavailable version re-pin† (3), resolver conflict relaxed† (3), missing dependency added† (3), `collections` → `collections.abc` rewrite (4)                                                                                |
| Rust      | `Cargo.lock` regeneration (1), nonexistent feature removed (1), toolchain pin (2), missing or yanked crate re-pin† (3), missing crate added† (3)                                                                                                                                                                                      |
| Go        | `go mod tidy` (1), `.go-version` pin (2), unavailable module version re-pin† (3). Checksum mismatches are never auto-fixed.                                                                                                                                                                                                           |
| Java      | `http://` repositories in the root `pom.xml` upgraded to `https://` (1), `.java-version` pin (2), unavailable artifact version re-pin† (3)                                                                                                                                                                                            |
| Static    | case-mismatched local references fixed (2), verified statically                                                                                                                                                                                                                                                                       |
| Security  | vulnerable direct npm dependencies, and pinned entries in Python `requirements*.txt`, upgraded within the same major version (3)                                                                                                                                                                                                      |

Some repairs do not change install, build or test results, so they are checked without running the project and
labelled `VERIFIED_STATIC`:

- **CI workflows.** GitHub Actions workflows of npm projects are modernised: `actions/*` v1–v3 become v4, retired
  runners become `*-latest`, and Node versions below 18 become the verified major. The rewritten workflow must be
  valid YAML and pass a re-scan. GitHub Actions itself is never run.
- **`.env.example`.** Environment variables the code reads but the example file does not mention are added to it.

## Demonstration

### `request/request` (real public repository, partial result)

This run of [`request/request`](https://github.com/request/request) at commit
`3c0cddc7c8eb60b470e9519da85896ed7ee0081e` (last commit 2020-02-11) used the default settings: no LLM key,
patch-only. It is recorded in [`e2e/fixtures/request-request`](e2e/fixtures/request-request), which contains the
snapshot, events, report and patch.

| Step     | What happened                                                                                                                                                                     |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Baseline | `npm install` on `node:22` fails with `ERESOLVE`: `karma-tap@3.2.1` declares a peer range of `karma@1.x \|\| 2.x`, while the project uses `karma@^3`. Test is blocked.            |
| Diagnose | The failure is classified as `peer-conflict`, with the npm log lines as evidence.                                                                                                 |
| Repair   | The strategy adds `.npmrc` with `legacy-peer-deps=true` (config change, invasiveness 1). Install is re-run in the sandbox: "Now passing: install." The fix is kept as `VERIFIED`. |
| Final    | The clean reinstall passes. `npm test` runs offline and fails: 1444 of 1471 assertions pass.                                                                                      |
| Report   | Health is `PARTIALLY_REVIVED` and coverage is `failing`. The patch adds one file (`.npmrc`). The lint check moved from blocked to passed.                                         |

The remaining failures are in `tests/test-tunnel.js`, which uses TLS certificates committed to the repository. Those
certificates have expired (`certificate has expired`). RepoRevive does not regenerate test credentials or edit tests
to hide failures, so it records a `SUGGESTED` manual follow-up and the job ends partially revived instead of revived.

In this run the final install took about 4 minutes and the test step about 6 minutes. A first install can approach
the default `INSTALL_TIMEOUT_SECONDS=600`, so raise it for live demos.

### `demo/peer-conflict-app` (controlled fixture, full recovery)

[`demo/peer-conflict-app`](demo/peer-conflict-app) is a small, intentionally broken fixture that pins `react@17.0.2` next to
`react-dom@16.14.0`. The `react-dom` package declares a peer dependency on `react@^16.14.0`, so npm 7 and later
refuse to install it. [`tests/integration/demo-fixture.test.ts`](tests/integration/demo-fixture.test.ts) runs the
fixture through the real pipeline and the real Docker sandbox, and asserts that:

1. The ecosystem is npm and the runtime is `node:22`.
2. Baseline install fails with a real `ERESOLVE` from npm, and test is blocked.
3. The root cause is `peer-conflict`, with evidence that mentions `react`.
4. The only verified attempt is `npmrc-legacy-peer-deps`, and install passes with it.
5. Final install, build and test all pass, with health `REVIVED` and coverage `full`.
6. The downloaded patch adds `.npmrc` (one line) and passes `git apply --check` against a pristine copy.

To run it, you need Docker, git, and network access so the sandbox can reach the npm registry during install:

```bash
npx cross-env REPOREVIVE_DOCKER_TESTS=1 vitest run tests/integration/demo-fixture.test.ts
```

To show the fixture in the web UI, submit its public copy,
[`hellcat-xyz/graveyard-greeter`](https://github.com/hellcat-xyz/graveyard-greeter). [JUDGES.md](JUDGES.md) lists the
steps and the observed result.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[Next.js pages]
  end
  subgraph Host[Application host, trusted]
    API[API routes]
    DB[(PostgreSQL via Prisma)]
    W[Worker]
    E[Engine: pipeline, diagnosis, strategies, verification, patch, report]
    P[Publisher]
  end
  subgraph Sandbox[Docker containers, untrusted code]
    S[clone, install, build, test]
  end
  REG[(Package registries and OSV, read-only GET)]
  LLM[(OpenAI-compatible API, optional)]
  GH[(GitHub API)]

  UI -- REST and SSE --> API
  API --> DB
  W -- claim jobs, write events --> DB
  W --> E
  E -- argv only --> S
  E --> REG
  E -.-> LLM
  W --> P
  P -- owner token, draft PR --> GH
```

- **Frontend.** The Next.js 15 App Router serves React 19 pages: the home page, the job page and a not-found page.
  The UI subscribes to job events over SSE.
- **API.** Route handlers in `src/app/api` create and cancel jobs, stream events, serve downloads, and handle GitHub
  OAuth and publication actions. Request bodies are validated with zod.
- **Database.** PostgreSQL is accessed through Prisma. The main models are:
  - `Resurrection`: one job.
  - `RepairAttempt`: one fix attempt.
  - `JobEvent`: the ordered event log, with a monotonic `seq` per job.
  - `RepositoryIntel` and `Finding`: analysis results.
  - `User`, `GithubConnection`, `GithubInstallation`, `RepositoryPermission` and `Publication`: GitHub sign-in and
    publishing.

  Schema changes go through `prisma/migrations`.

- **Job queue.** Jobs are rows in the database.
  - Workers claim them with `FOR UPDATE SKIP LOCKED` and refresh a heartbeat every 30 seconds.
  - A job whose heartbeat is more than 3 minutes old is restarted once from a fresh clone, then marked failed.
  - On shutdown, a worker waits `WORKER_SHUTDOWN_GRACE_SECONDS` for running jobs, then hands them back to the queue.
- **Event streaming.** `GET /api/resurrections/:id/events` polls `JobEvent` rows after a cursor, taken from
  `Last-Event-ID` or `?after=`. Reconnecting therefore neither loses nor duplicates events.
- **Engine.** `src/engine` is framework-free TypeScript.
  - The pipeline depends only on ports: `Sandbox`, `EventSink`, `PackageRegistry`, `UpstreamResolver`,
    `VulnerabilityDatabase`, `LlmClient` and `GitHubApi`.
  - Each ecosystem implements one `Ecosystem` interface under `src/engine/ecosystems/<id>/`.
  - Status changes go through the state machine in `src/engine/core/state.ts`.
- **Sandbox.** `src/sandbox/docker-sandbox.ts` calls the Docker CLI with `spawn` and argv arrays. It never builds a
  shell string.
- **LLM integration.** `src/engine/llm` holds an OpenAI-compatible client, a budget wrapper, the context builder, and
  path and integrity guards.
- **GitHub integration.** `src/server/github` holds OAuth, sessions and token encryption. `src/engine/publish` holds
  the publish policy, the state machine and the publisher, which uses the Git Data API.

```
src/app          Next.js pages and API routes
src/components   React UI
src/engine       pipeline, core/, ecosystems/, intel/, llm/, publish/, ci/, report
src/sandbox      Docker sandbox
src/server       config, Prisma, job queue, event sink, GitHub auth, publications, downloads
src/worker       worker process entry point
prisma/          schema and migrations
tests/           Vitest unit, property, pipeline and integration tests
e2e/             Playwright tests and the recorded request/request fixture
demo/            controlled demonstration fixture
```

## Getting started

### Prerequisites

| Requirement           | Needed for                                                               |
| --------------------- | ------------------------------------------------------------------------ |
| Node.js 20.9 or later | Web app and worker (CI uses Node 22)                                     |
| PostgreSQL 14+        | Jobs and events. `docker-compose.yml` provides PostgreSQL 16.            |
| Docker                | Running jobs. The worker needs a Docker daemon it can reach.             |
| git                   | Only for tests that run `git apply`. The app never runs git on the host. |

### Install and run

```bash
npm ci                          # also runs prisma generate
cp .env.example .env            # PowerShell: Copy-Item .env.example .env
docker compose up -d db         # PostgreSQL on 127.0.0.1:55432, user/password/db "reporevive"
npm run db:deploy               # apply migrations
```

The default `DATABASE_URL` in `.env.example` matches the compose service. These credentials are local-development
placeholders only. If port 55432 is taken, set `REPOREVIVE_DB_PORT` in `.env` and use the same port in `DATABASE_URL`.
Next, start the web app and the worker in separate terminals:

```bash
# Terminal 1: web UI and API on http://localhost:3000
npm run build
npm start          # or: npm run dev

# Terminal 2: the worker that runs jobs in Docker (reads .env)
npm run worker
```

If PowerShell refuses to run `npm` because of the execution policy, use `npm.cmd` (for example `npm.cmd run worker`)
or run the commands from `cmd`.

The first job for each ecosystem pulls its runtime image, which takes a few minutes. Jobs stay queued until a worker
is running, and the job page says so.

The worker controls Docker, which is root-equivalent on Linux. Run it on a dedicated machine or VM if you accept
repositories from other people.

Before it accepts jobs, the worker checks from a sandbox container whether networked steps (clone and install) can
reach the database or the cloud metadata service, and exits with an explanation if they can. On Docker Desktop
(Windows and macOS) this check fails with the compose database, because Docker Desktop forwards
`host.docker.internal` to ports the host publishes on 127.0.0.1. Either run the worker on a Linux host with the
firewall rules in [SECURITY.md](SECURITY.md#deployment-requirements), or, on a trusted single-user machine that only
processes repositories you trust, set `SANDBOX_ALLOW_EXPOSED_SERVICES=true` to accept the risk.

### Optional: GitHub draft pull requests

Patch-only is the default and needs no GitHub configuration. To enable publishing, set all of `GITHUB_APP_CLIENT_ID`,
`GITHUB_APP_CLIENT_SECRET`, `APP_BASE_URL`, `SESSION_SECRET` and `TOKEN_ENCRYPTION_KEY`, then restart the web app and
the worker. Setting only some of these is a startup error.

**GitHub App mode** (default):

1. Create a GitHub App under Settings → Developer settings → GitHub Apps.
2. Set the callback URL to `<APP_BASE_URL>/api/github/callback`.
3. Enable _Request user authorization (OAuth) during installation_, and keep _Expire user authorization tokens_ on.
   Webhooks can stay off.
4. Grant these repository permissions:
   - _Contents_: read and write
   - _Pull requests_: read and write
   - _Metadata_: read-only
   - _Administration_: write, only if you want the fork path

   Do not grant _Workflows_.

5. Install the app on the repositories you want to publish to, and set `GITHUB_APP_SLUG` so the UI can link to the
   installation page.

**OAuth App mode.** A GitHub App token only works where the app is installed. To fork and open draft PRs on
third-party public repositories, create an OAuth App with the same callback URL instead. Put its client id and secret
in the `GITHUB_APP_CLIENT_*` variables and set `GITHUB_OAUTH_SCOPE=public_repo`.

Generate the two secrets with:

```bash
openssl rand -hex 32      # SESSION_SECRET
openssl rand -base64 32   # TOKEN_ENCRYPTION_KEY
```

## Environment variables

All variables are validated in [`src/server/config.ts`](src/server/config.ts).
[`.env.example`](.env.example) lists each one with its default. Next.js and `npm run worker` both read `.env`.

### Core

| Variable                | Required | Default   | Purpose                                                                         |
| ----------------------- | -------- | --------- | ------------------------------------------------------------------------------- |
| `DATABASE_URL`          | yes      | none      | PostgreSQL connection string.                                                   |
| `REPOREVIVE_DATA_DIR`   | no       | `./.data` | Per-job workspaces and caches. The path must be one Docker can bind-mount.      |
| `RATE_LIMIT_PER_MINUTE` | no       | `5`       | New jobs per client IP per minute.                                              |
| `MAX_REPO_SIZE_MB`      | no       | `300`     | Largest repository accepted, according to GitHub API metadata.                  |
| `GITHUB_TOKEN`          | no       | none      | Raises GitHub API rate limits for read-only lookups. Never passed to sandboxes. |

### Worker and sandbox

| Variable                                                                                            | Default                    | Purpose                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WORKER_CONCURRENCY`                                                                                | `2`                        | Jobs each worker runs in parallel.                                                                                                                              |
| `JOB_TIMEOUT_MINUTES`                                                                               | `45`                       | Time budget per job. Once spent, the repair loop stops and remaining projects are skipped.                                                                      |
| `WORKER_SHUTDOWN_GRACE_SECONDS`                                                                     | `60`                       | How long a stopping worker waits before handing jobs back.                                                                                                      |
| `MAX_REPAIR_ATTEMPTS`                                                                               | `12`                       | Repair attempts per project.                                                                                                                                    |
| `MAX_SUBPROJECTS`                                                                                   | `4`                        | Most projects verified per repository.                                                                                                                          |
| `SANDBOX_MEMORY`, `SANDBOX_CPUS`, `SANDBOX_PIDS_LIMIT`                                              | `2g`, `2`, `512`           | Container limits.                                                                                                                                               |
| `CLONE_TIMEOUT_SECONDS`, `INSTALL_TIMEOUT_SECONDS`, `BUILD_TIMEOUT_SECONDS`, `TEST_TIMEOUT_SECONDS` | `180`, `600`, `600`, `600` | Per-command timeouts. The container is killed when a timeout is reached.                                                                                        |
| `SANDBOX_NETWORK_FOR_BUILD`                                                                         | `false`                    | Gives build and test network access.                                                                                                                            |
| `SANDBOX_ALLOW_EXPOSED_SERVICES`                                                                    | `false`                    | Lets the worker start even though networked sandbox steps can reach the database or cloud metadata (startup preflight). Only for a trusted single-user machine. |
| `MAX_FILES_MODIFIED`, `MAX_PATCH_KB`                                                                | `50`, `1024`               | Per-job change budgets.                                                                                                                                         |
| `RUNTIME_VERIFICATION`, `RUNTIME_STARTUP_SECONDS`                                                   | `false`, `60`              | Optional probe that starts a Node.js app's `start` script offline and sends GET requests to discovered routes. It does not affect acceptance.                   |

### Repository analysis

| Variable                                                                                          | Default                      | Purpose                                                            |
| ------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------ |
| `ANALYSIS_MAX_FILES`, `ANALYSIS_MAX_FILE_KB`, `ANALYSIS_MAX_TOTAL_MB`, `ANALYSIS_TIMEOUT_SECONDS` | `20000`, `512`, `128`, `120` | Limits for host-side, read-only analysis.                          |
| `VULN_DB`                                                                                         | `osv`                        | `osv` queries `api.osv.dev`; `off` disables vulnerability lookups. |

### LLM (optional)

| Variable                             | Default                     | Purpose                                                                         |
| ------------------------------------ | --------------------------- | ------------------------------------------------------------------------------- |
| `LLM_API_KEY`                        | none                        | Enables the LLM repair strategy. Without it, only deterministic strategies run. |
| `LLM_BASE_URL`                       | `https://api.openai.com/v1` | Any OpenAI-compatible chat completions endpoint.                                |
| `LLM_MODEL`                          | `gpt-4o-mini`               | Model used for both the proposal and the review.                                |
| `LLM_MAX_ATTEMPTS_PER_ISSUE`         | `3`                         | Most LLM proposals per issue.                                                   |
| `LLM_MAX_REQUESTS`, `LLM_MAX_TOKENS` | `30`, `400000`              | Per-job request and token budgets.                                              |

### GitHub publishing (optional)

The variables below must be set together, except `GITHUB_APP_SLUG` and `GITHUB_OAUTH_SCOPE`. Leave them all empty to
stay in patch-only mode.

| Variable                   | Purpose                                                                                                                                 |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `GITHUB_APP_CLIENT_ID`     | GitHub App (or OAuth App) client id.                                                                                                    |
| `GITHUB_APP_CLIENT_SECRET` | Matching client secret.                                                                                                                 |
| `GITHUB_APP_SLUG`          | Optional. App slug, used for the installation link.                                                                                     |
| `GITHUB_OAUTH_SCOPE`       | Optional. Set to `public_repo` for OAuth App mode; leave empty for GitHub App mode.                                                     |
| `APP_BASE_URL`             | Public origin of the app. The OAuth callback is `<APP_BASE_URL>/api/github/callback`, and mutating requests must come from this origin. |
| `SESSION_SECRET`           | At least 32 characters. Signs session and OAuth state cookies.                                                                          |
| `TOKEN_ENCRYPTION_KEY`     | Base64 of exactly 32 bytes. Encrypts stored GitHub tokens.                                                                              |

## Testing

| Command                | What it runs                                                                                                                                                 | Needs                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| `npm run format:check` | Prettier                                                                                                                                                     | Node                              |
| `npm run typecheck`    | `tsc --noEmit`                                                                                                                                               | Node                              |
| `npm run lint`         | ESLint                                                                                                                                                       | Node                              |
| `npm test`             | Unit, fast-check property and scripted-sandbox pipeline tests, plus patch tests that run `git apply`                                                         | Node, git                         |
| `npm run test:docker`  | Every file in `tests/integration` with Docker enabled: sandbox restrictions, network isolation, hostile scripts, runtime image smoke tests, the demo fixture | Docker, network                   |
| `npm run test:e2e`     | Playwright against a production build, on desktop and mobile Chromium                                                                                        | `npx playwright install chromium` |
| `npm run build`        | Production build                                                                                                                                             | Node                              |

Two suites need extra setup.

**Database tests** run against a real PostgreSQL with migrations applied:

```bash
npx cross-env REPOREVIVE_DB_TESTS=1 DATABASE_URL="postgresql://reporevive:reporevive@127.0.0.1:55432/reporevive?schema=public" vitest run tests/integration/db.test.ts
```

**The live GitHub test** creates one real branch and one draft PR in a repository you own. Close the PR and delete the
branch by hand afterwards.

```bash
npx cross-env REPOREVIVE_GITHUB_LIVE_TESTS=1 GITHUB_TEST_TOKEN=<token> GITHUB_TEST_REPO=<owner>/<repo> vitest run tests/integration/github-live.test.ts
```

Each layer proves something different:

- **Unit, property and pipeline tests** run the real engine against `FakeSandbox`, a scripted model of install,
  build and test outcomes. They check diagnosis, acceptance, rollback, patch and report decisions on realistic logs.
  They do not show that any real repository builds. Python, Rust, Go, Maven and static-site repairs, and the LLM
  strategy, are covered only at this level.
- **Docker tests** start real containers. They check the sandbox restrictions, and `demo-fixture.test.ts` shows a
  real npm repair end to end. The other runtime images get a smoke test (the toolchain runs inside the sandbox) and
  no repair.
- **Playwright tests** check the UI only. They replay the recorded `request/request` run through mocked
  `/api/resurrections/*` routes, so they need no database, worker or Docker. One test sends invalid input to the real
  API without mocks.

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs four jobs:

- format, type check, lint, `npm test` and the production build
- migrations, a schema drift check and the database tests on PostgreSQL 16
- the Playwright suite
- the Docker suite, on pushes to `main` only

The live GitHub test is never run in CI.

## Security

RepoRevive assumes the cloned repository is hostile. Its install scripts, build and tests may try to read host
secrets, reach the network, exhaust resources, escape the container, plant symlinks for the host to follow, or rewrite
files so that a broken project looks fixed.

| Boundary         | What the code enforces                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Container        | `--cap-drop ALL`, `--security-opt no-new-privileges`, `--read-only`, `--tmpfs /tmp`, a non-root `--user`, `--memory`/`--memory-swap`, `--cpus`, `--pids-limit` and `--ipc none`. The only mounts are the job workspace and a per-job cache, and the Docker socket is never mounted. Images must match the allow-list.                                                                                                                         |
| Network          | Clone, dependency install and lockfile regeneration get network access. Build, test, checks and the runtime probe run with `--network none`, unless `SANDBOX_NETWORK_FOR_BUILD=true`. At startup the worker probes the database and cloud-metadata addresses from a sandbox container and refuses to run jobs if any answers, unless `SANDBOX_ALLOW_EXPOSED_SERVICES=true`. This is detection, not a firewall: see [Known gaps](#known-gaps). |
| Host process     | Docker is called through `spawn` with argv arrays. The host never runs `git` or any repository code. Cloning happens in a container, and patches are generated in TypeScript.                                                                                                                                                                                                                                                                 |
| Filesystem       | All host access to the clone goes through `Workspace`. It rejects absolute paths, `..`, backslashes, NUL bytes and symlinks anywhere on the path, and caps reads at 8 MiB.                                                                                                                                                                                                                                                                    |
| Tampering        | After each verification command, manifests and engine-edited files are rewritten to the content the engine expects. The patch is built only from engine-tracked edits, so files that scripts change never reach it.                                                                                                                                                                                                                           |
| Credentials      | The sandbox receives only environment variables the engine builds. Names matching `DATABASE_URL`, `LLM_API_KEY`, `GITHUB_*`, `DOCKER_*`, `AWS_*`, `REPOREVIVE_*`, `*TOKEN*`, `*SECRET*`, `*PASSWORD*`, `*API_KEY*` or `*PRIVATE_KEY*` are refused.                                                                                                                                                                                            |
| Redaction        | Token formats, private keys, credentials in database URLs and high-entropy secret assignments are redacted from job events (including publication events), verification logs, finding evidence, worker crash messages, LLM context and PR bodies.                                                                                                                                                                                             |
| Patch validation | Patch paths that git would quote, `.`/`..` segments and binary content are refused. LLM edits pass the path, integrity and size guards described above (including a ban on adding or changing npm lifecycle and pre/post hook scripts), and are then verified like any other fix.                                                                                                                                                             |
| Lifetime         | Each sandbox command has a timeout that runs `docker kill`; a timed-out container is then force-removed before the host touches the workspace again, and the job fails if that is impossible. Cancelling kills the job's running containers, which are labelled `reporevive.job=<id>`. The job workspace is removed after every outcome, including failure and cancellation.                                                                  |
| API              | GitHub URLs are parsed and canonicalised to `https://github.com/<owner>/<repo>`, rejecting other hosts, credentials and ports. Private or missing repositories are rejected by an API pre-check. Bodies are validated with zod, and job creation is rate-limited per client address (the rightmost `X-Forwarded-For` entry). Responses carry `nosniff`, `X-Frame-Options: DENY`, a referrer policy and a permissions policy.                  |
| Job ownership    | Jobs started while signed in belong to that user, and other users get 404 on every job route. Cancelling an anonymous job needs the capability cookie (`HttpOnly`, `SameSite=Strict`) issued to the browser that started it; only its SHA-256 is stored. Publication routes, cancelling an owned job and GitHub disconnect require the `Origin` header to match `APP_BASE_URL`.                                                               |
| GitHub           | Tokens are encrypted with AES-256-GCM, with the user id as associated data, and are decrypted only inside the publish call. OAuth state is random, HMAC-signed, compared in constant time and single-use. The publisher only creates trees, commits, a new branch, a fork and a draft PR. There is no code path that merges, approves, force-pushes or writes to the default branch.                                                          |

### Publishing rules

`evaluatePublishPolicy` (`src/engine/publish/policy.ts`) runs when a job finishes, again on every approve or retry,
and once more in the worker immediately before anything is written to GitHub, using the job evidence stored in the
database. A publication is allowed only if all of these hold:

- The job owner chose a PR mode.
- The health is `REVIVED`, or `PARTIALLY_REVIVED` with the _publish partial repair_ option.
- Install passed in the final verification.
- There is at least one publishable file.
- The verified base commit is known.

The publisher also enforces these rules:

- **Drift check.** The base branch must still point at the verified commit. Otherwise publishing stops with a drift
  error.
- **Branch.** Changes are committed to `reporevive/fix-<job id prefix>`.
- **Excluded files.** Workflow files are left out of the PR. Binaries, symlinks, submodules, oversized files and
  `.git` or `node_modules` paths block the publication.
- **Idempotency.** One publication row per job and a marker in the commit message let retries reuse the existing
  branch and PR.

### Known gaps

- **No egress firewall in code.** Clone and install need the network, and install runs repository code. RepoRevive
  cannot restrict where those containers connect; the startup preflight only detects the database and metadata
  addresses it knows about. On Docker Desktop, install containers can reach host services through
  `host.docker.internal` and other containers by IP. Production needs the host firewall described in
  [SECURITY.md](SECURITY.md#deployment-requirements).
- **Anonymous jobs are public to read.** Jobs started without signing in appear in the recent-jobs list and anyone
  can view them by id. Only the creating browser can cancel them.
- **Rate limit.** The rate limit is in memory, applies per process and only to job creation. It keys on the rightmost
  `X-Forwarded-For` entry, which is reliable only behind a reverse proxy that appends the client address. Exposed
  directly, a client can still choose that value.
- **Redaction coverage.** Attempt rationales and diffs are stored as generated.
- **Job deadline.** `JOB_TIMEOUT_MINUTES` is a budget, not a hard kill. Per-command timeouts still apply.
- **Orphan containers.** They are reaped on cancel, at job end and on shutdown. Nothing sweeps them at worker startup.
- **Docker access.** Docker access is root-equivalent on Linux, so the worker host must be trusted and dedicated.

See [SECURITY.md](SECURITY.md) for the threat model, the fixed vulnerabilities and how to report new ones.

## Limitations

- **Public repositories only.** Private or missing repositories are rejected with a clear message, either by the GitHub
  API pre-check or, if that check is unavailable, when the clone fails.
- **Uneven maturity.** Node.js is the only ecosystem with a real-container repair test and a recorded public
  repository run. Python, Rust, Go and Maven strategies are tested against the scripted sandbox only.
- **Yarn and pnpm lockfiles.** Only npm lockfiles are regenerated. For Yarn and pnpm projects only `package.json` is
  edited, and the npm security upgrade declines to run when such a lockfile is present.
- **Offline build and test.** Tests that need the network, a database or other services fail in the sandbox,
  because there are no service containers. Maven offline test runs can fail when Surefire providers were not fetched
  during install.
- **Stock images.** Images are not customised, so projects that need system libraries (for example OpenSSL headers
  or `libpq`) cannot be fixed.
- **Network-dependent install.** Install depends on the public registries being reachable. Unpublished packages and
  registry outages are reported as suggestions, not fixed.
- **Problems outside the code.** Expired test certificates, flaky timing-sensitive tests and dead third-party
  services are reported, not repaired.
- **Static rules.** They are pattern-based, not data-flow analysis, so no findings does not mean the code is safe.
  Automatic security fixes are limited to same-major upgrades of direct npm dependencies and pinned Python
  `requirements*.txt` entries.
- **CI changes.** CI modernisation is checked statically; GitHub Actions is not executed.
- **LLM repair.** It needs `LLM_API_KEY` and costs tokens. Its usefulness depends on the configured model, and the
  reviewer is the same model with a different prompt. Neither call counts as verification.
- **GitHub publishing.** It needs a GitHub App or OAuth App. Forking third-party repositories only works in OAuth App
  mode or where the app is installed with the right permissions.
- **Runtime probe.** It covers Node.js apps with a `start` script only, and sends unauthenticated GET requests.

## Roadmap

These items are planned. None of them is implemented yet.

- Adapters for Gradle, .NET and Bun, which are currently detected only.
- Real-repository regression runs for Python, Rust, Go and Maven, to match the Node.js coverage.
- More deterministic strategies, including Yarn and pnpm lockfile regeneration.
- Service containers for tests that need a database or network services.
- Per-workspace reporting inside JS and Rust workspaces.
- Runtime probes for Python, Go and Java applications.

## Contributing

There is no formal contribution guide yet. Issues and pull requests are welcome on
[GitHub](https://github.com/hellcat-xyz/RepoRevive). Before opening a PR, run `npm run format:check`,
`npm run typecheck`, `npm run lint` and `npm test`.

The design specs and project conventions used to build RepoRevive are in [`.kiro/specs`](.kiro/specs) and
[`.kiro/steering`](.kiro/steering). They cover the dependency direction, the strategy rules and the sandbox
requirements.

## License

[MIT](LICENSE)
