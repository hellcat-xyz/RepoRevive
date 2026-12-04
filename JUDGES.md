# RepoRevive v1.0.0-kiroween: judge testing guide

This guide installs RepoRevive from scratch, runs one controlled recovery, and tells you what you should see. It
needs no paid API keys and no GitHub sign-in. Repairs are deterministic, every change is verified in a Docker
sandbox, and the output is a report plus a `.patch` file.

Plan for about 15 minutes of setup (most of it `npm ci` and the first Docker image pull) and about 3 minutes for the
demo job.

## 1. Prerequisites

| Requirement                                                  | Notes                                                                                 |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Node.js 22 LTS (20.9 or later works)                         | Web app and worker. CI uses Node 22.                                                  |
| Docker Desktop (Windows, macOS) or Docker Engine 24+ (Linux) | With Compose v2 (`docker compose version`). Runs PostgreSQL and every repository job. |
| Internet access                                              | GitHub (clone), the npm registry (install inside the sandbox), `api.osv.dev`.         |
| git                                                          | Only for the optional test commands in section 6.                                     |
| About 5 GB free disk                                         | `node_modules`, the `node:22` and `postgres:16-alpine` images, job workspaces.        |

Ports used: `3000` (web app) and `127.0.0.1:55432` (PostgreSQL). Section 3 shows how to change the database port.

## 2. Get the release

Either download `reporevive-v1.0.0-kiroween.zip` from the GitHub release and check it:

```bash
# Linux / macOS
sha256sum -c reporevive-v1.0.0-kiroween.zip.sha256      # macOS: shasum -a 256 -c ...
unzip reporevive-v1.0.0-kiroween.zip && cd reporevive-v1.0.0-kiroween
```

```powershell
# Windows PowerShell: compare the printed hash with the .sha256 file
Get-FileHash .\reporevive-v1.0.0-kiroween.zip -Algorithm SHA256
Expand-Archive .\reporevive-v1.0.0-kiroween.zip -DestinationPath .
cd .\reporevive-v1.0.0-kiroween
```

or clone the tag:

```bash
git clone --branch v1.0.0-kiroween https://github.com/hellcat-xyz/RepoRevive.git && cd RepoRevive
```

The package contains source code only. It has no `.env`, credentials, database contents, `node_modules` or build
output.

## 3. Install with a fresh database

```bash
npm ci                                  # installs dependencies and generates the Prisma client
cp .env.example .env                    # PowerShell: Copy-Item .env.example .env
docker compose -p reporevive-kiroween up -d --wait db
npm run db:deploy                       # applies all 5 migrations to the empty database
```

`-p reporevive-kiroween` gives the database its own Compose project and volume (`reporevive-kiroween_pgdata`), so it
never reuses a RepoRevive database you already have. The database listens on `127.0.0.1` only, and its credentials
are local placeholders.

If port 55432 is already in use, set a different port in `.env` in both places before running `docker compose`:

```dotenv
REPOREVIVE_DB_PORT=55433
DATABASE_URL="postgresql://reporevive:reporevive@127.0.0.1:55433/reporevive?schema=public"
```

Leave every other value at its default. In particular, `LLM_API_KEY` and all `GITHUB_*`, `SESSION_SECRET` and
`TOKEN_ENCRYPTION_KEY` values stay empty. That keeps RepoRevive in its default mode: deterministic repairs only and
patch-only output, with no sign-in.

If PowerShell refuses to run `npm` because of the execution policy, use `npm.cmd` instead.

`npm ci` ends with an `npm audit` summary of about 15 advisories, and with `install-scripts` warnings on newer npm
versions. The advisories are in development and tooling packages (Vitest, typescript-eslint, the Prisma CLI and its
dependencies). Most of the fixes need major-version upgrades, which this release does not include. The warnings do
not stop the install. Check the result with `npm ls --depth=0`, which should exit without errors.

## 4. Start the app and the worker

Terminal 1, the production web app:

```bash
npm run build
npm start                               # http://localhost:3000
```

Terminal 2, the worker that runs jobs in Docker. Which command you use depends on your Docker setup. Read
section 5 before choosing.

```bash
# Linux host prepared as in section 5: all security checks pass without any opt-in
npm run worker
```

```bash
# Docker Desktop (Windows/macOS), supervised demo only: accept the documented risk for this session
SANDBOX_ALLOW_EXPOSED_SERVICES=true npm run worker              # macOS / Linux shells
```

```powershell
$env:SANDBOX_ALLOW_EXPOSED_SERVICES = 'true'; npm run worker    # Windows PowerShell
```

The worker is ready when it prints a line like:

```text
[worker] <host>-<pid>-<id> ready (concurrency 2, AI agents off, vulnerability DB osv)
```

`AI agents off` confirms that no LLM is configured. Jobs wait in the queue until a worker is running.

## 5. Docker Desktop networking limitation and the safe Linux setup

RepoRevive treats every repository as hostile. Clone and dependency install need network access, and install runs
the repository's own scripts. Build and test always run with `--network none`, and every container has no
capabilities, a read-only root filesystem, a non-root user and resource limits.

Before it accepts jobs, the worker starts a sandbox container and checks whether that container can reach the
RepoRevive database (through `host.docker.internal`, `gateway.docker.internal` or `172.17.0.1`) or the cloud
metadata address `169.254.169.254`. If any of them answers, the worker refuses to start:

```text
[worker] fatal Error: Refusing to run jobs: sandbox containers with network access can reach host.docker.internal:55432 ...
```

**On Docker Desktop this check fails by design.** Docker Desktop forwards `host.docker.internal` to ports that the
host publishes on `127.0.0.1`, which includes the Compose database. RepoRevive cannot firewall that from inside the
app. `SANDBOX_ALLOW_EXPOSED_SERVICES=true` lets the worker start anyway and logs a `WARNING` naming the reachable
addresses. This is safe enough for a supervised test that only processes the demo repository below. It is not safe
for repositories you do not trust: their install scripts could read or change the RepoRevive database. The variable
does not disable any other check. The sandbox flags, network-off build and test, secret filtering and publish policy
all stay in force.

**Recommended safe setup: a dedicated Linux VM.** Run the worker on a Linux host or VM used only for RepoRevive, with
Docker Engine, and block container traffic to the host, private networks and metadata:

```bash
sudo iptables -I INPUT -i docker0 -j DROP
sudo iptables -I DOCKER-USER -i docker0 -d 169.254.0.0/16 -j DROP
sudo iptables -I DOCKER-USER -i docker0 -d 10.0.0.0/8 -j DROP
sudo iptables -I DOCKER-USER -i docker0 -d 172.16.0.0/12 -j DROP
sudo iptables -I DOCKER-USER -i docker0 -d 192.168.0.0/16 -j DROP
# If your DNS resolver has a private address, allow it first, for example:
# sudo iptables -I DOCKER-USER -i docker0 -d 10.0.0.2 -p udp --dport 53 -j ACCEPT
```

Also set `{"icc": false}` in `/etc/docker/daemon.json` and restart Docker. Then start the worker with plain
`npm run worker`. Its preflight must print
`Sandbox network preflight: no host or metadata service reachable.` Adapt the rules to your network and test them
before use. The project's automated tests do not exercise these firewall rules. See
[SECURITY.md](SECURITY.md#deployment-requirements) for the full deployment requirements.

## 6. Run the controlled demonstration

The demonstration repository is **https://github.com/hellcat-xyz/graveyard-greeter**. It is an intentionally broken
fixture written for RepoRevive in 2026, not an abandoned project. Its content matches
[`demo/peer-conflict-app`](demo/peer-conflict-app) plus a README and an MIT license, and its commit dates are real. It
pins `react@17.0.2` next to `react-dom@16.14.0`. `react-dom@16.14.0` declares a peer dependency on `react@^16.14.0`.
npm 6 only warned about that, but npm 7 and later stop with `ERESOLVE`, so the project does not install.

1. Open http://localhost:3000.
2. Paste `https://github.com/hellcat-xyz/graveyard-greeter`.
3. Keep the default options (patch only), then click **Exhume**.
4. Watch the job page. When the health badge shows **Revived**, use **Downloads** to get the `.patch`, `report.json`
   and `report.md`.

### Expected recovery results

| Stage    | Expected result                                                                                     |
| -------- | --------------------------------------------------------------------------------------------------- |
| Detect   | Node.js / npm, runtime `node:22`, no lockfile.                                                      |
| Baseline | install **failed** with `npm error code ERESOLVE`. Build and test are **blocked**.                  |
| Diagnose | Root cause `peer-conflict` (npm 7+ strict peer resolution), with npm log lines mentioning `react`.  |
| Repair   | `npmrc-legacy-peer-deps` adds `.npmrc` containing `legacy-peer-deps=true` (config change, level 1). |
| Verify   | install, build and test **pass** in the sandbox. The fix is labelled **VERIFIED** (runtime).        |
| Report   | Health **REVIVED**, coverage **full**. The patch adds exactly one file, `.npmrc`, with one line.    |

### Observed result for this release (2026-12-04)

This run was submitted through the web UI in a browser, against the extracted release zip, on Windows 11 with Docker
Desktop 29.10.1 and Node 26.14. It used a new database, no LLM key, publishing off, and
`SANDBOX_ALLOW_EXPOSED_SERVICES=true` for this trusted fixture only.

| Item               | Observed                                                                                      |
| ------------------ | --------------------------------------------------------------------------------------------- |
| Commit             | `69a79fc04f0a97d8b9c52d0a808d4aaecf1fed54`                                                    |
| Baseline           | install failed (log contains `ERESOLVE`). Build and test skipped (blocked)                    |
| Repair attempt 1   | `npmrc-legacy-peer-deps`, **VERIFIED**: "Now passing: install, build, test."                  |
| Final verification | install, build and test passed. Coverage `full`                                               |
| Health             | **REVIVED**                                                                                   |
| Patch              | `hellcat-xyz-graveyard-greeter-revived.patch`, adds `.npmrc` (+1). `git apply --check` passed |
| Duration           | 21.5 s from job start to finish (25.2 s from clicking Exhume to the Revived badge)            |

The `node:22` image was already cached for this run. The first run on a new machine also pulls it, which takes a
few extra minutes.

To check the patch against a pristine copy:

```bash
git clone https://github.com/hellcat-xyz/graveyard-greeter /tmp/gg && cd /tmp/gg
git apply --check /path/to/hellcat-xyz-graveyard-greeter-revived.patch
git apply /path/to/hellcat-xyz-graveyard-greeter-revived.patch && cat .npmrc   # legacy-peer-deps=true
```

### Without any GitHub repository

The same fixture runs through the real pipeline and the real Docker sandbox in an automated test, with the same
assertions as the table above. It needs Docker and npm registry access, but no database, worker or GitHub:

```bash
npx cross-env REPOREVIVE_DOCKER_TESTS=1 vitest run tests/integration/demo-fixture.test.ts
```

The test passes a simulated commit date (2021-06-01) to the pipeline. The `.npmrc` repair does not depend on it.

### A real unmaintained repository (optional, slow)

`https://github.com/request/request` (last commit 2020-02-11) shows a partial recovery on real-world code. Expect
about 30 minutes on a laptop. The expected result is health **PARTIALLY_REVIVED**: the `.npmrc` repair is
**VERIFIED** and the final install passes. `npm test` then fails because certificates committed to the repository
have expired, and RepoRevive does not edit tests to hide that. The patch adds `.npmrc` only. A slow install inside
a repair attempt can also produce a **SUGGESTED** "install step timed out" follow-up. The README section
[Demonstration](README.md#demonstration) describes a recorded run.

## 7. Optional checks

| Command                                                                    | What it shows                                                                                |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `npm run typecheck`, `npm run lint`, `npm run format:check`                | Static checks pass.                                                                          |
| `npm test`                                                                 | Unit, property-based and scripted-sandbox pipeline tests (needs git).                        |
| `npx cross-env REPOREVIVE_DOCKER_TESTS=1 vitest run tests/integration`     | Real-container sandbox restrictions, network isolation, hostile scripts, demo.               |
| `curl -s http://localhost:3000/api/github/status` (PowerShell: `curl.exe`) | Prints `{"configured":false,"connected":false}`: publishing is off, so no sign-in is needed. |

Several Docker tests depend on Linux uid and permission semantics and skip themselves on Windows and macOS.

## 8. Troubleshooting

| Symptom                                                          | Cause and fix                                                                                                                   |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Worker exits with `Refusing to run jobs: ... can reach ...`      | The network preflight (section 5). Use the Linux setup, or the documented opt-in for a supervised demo.                         |
| Worker exits with a Docker error                                 | Docker is not running or not reachable. Start Docker Desktop or the Docker service, then check `docker version`.                |
| `docker compose up` fails with "port is already allocated"       | Port 55432 is taken. Set `REPOREVIVE_DB_PORT` and the port in `DATABASE_URL` (section 3).                                       |
| `The column ... does not exist` or `P2021` / `P2022` from Prisma | Migrations were not applied to this database. Run `npm run db:deploy`.                                                          |
| The job stays queued                                             | No worker is running, or it exited. Check terminal 2.                                                                           |
| Submitting a URL returns a GitHub rate-limit error               | The unauthenticated GitHub API allows 60 requests per hour per IP. Wait, or set an optional read-only `GITHUB_TOKEN` in `.env`. |
| The first job is slow                                            | The first job pulls `node:22` (about 1 GB). Later jobs reuse it.                                                                |

## 9. Clean up

```bash
docker compose -p reporevive-kiroween down -v   # removes this release's database container and volume only
```

Stop the web app and worker with Ctrl+C. The worker removes each job's workspace and containers when the job ends.
