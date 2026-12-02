# Security

RepoRevive clones and runs code from repositories it does not control. This document describes what it protects,
how, what it does not protect, and what an operator has to provide.

## Reporting a vulnerability

Please do not open a public issue with exploit details. Use GitHub's private vulnerability reporting on
[hellcat-xyz/RepoRevive](https://github.com/hellcat-xyz/RepoRevive/security) if it is enabled. Otherwise, open an issue
that only asks for a private contact. Include the commit, the affected file, and steps to reproduce.

Only the latest commit on `main` receives fixes.

## Threat model

- **The cloned repository is hostile.** Its install scripts, build and tests may try to read host secrets, reach the
  network, exhaust resources, escape the container, plant symlinks for the host to follow, or rewrite files so a broken
  project looks fixed.
- **Repository content is untrusted input to the LLM.** README and source text can carry prompt-injection
  instructions. Model output is treated as untrusted.
- **Users may be malicious.** They may try to read or cancel other people's jobs, bypass the rate limit, or publish an
  unverified repair.
- **Trusted:** the worker host, the database, and the operator's configuration. GitHub tokens are decrypted only inside
  the publish step on the worker and are never given to a sandbox or to the LLM.

## Enforced protections and their evidence

| Protection                                                                                                                                        | Where                                                            | Evidence                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Containers run with `--cap-drop ALL`, `no-new-privileges`, read-only root, non-root user, memory/CPU/pids limits, `--ipc none`, no Docker socket  | `src/sandbox/docker-sandbox.ts`                                  | `tests/unit/sandbox-args.test.ts`, `sandbox-security.test.ts`             |
| Build, test, checks and the runtime probe run with `--network none`                                                                               | ecosystem plans, `src/engine/verifier.ts`                        | `sandbox-security.test.ts` (DNS and raw TCP blocked)                      |
| Host secrets never reach containers: env is built by the engine and secret-like names are refused                                                 | `src/engine/core/images.ts`                                      | `sandbox-security.test.ts`, `tests/pipeline/sandbox-boundary.test.ts`     |
| Host file access only through `Workspace`: no absolute paths, `..`, backslashes, NUL, or symlinks anywhere on the path                            | `src/engine/core/workspace.ts`                                   | `tests/property/workspace.test.ts`, `sandbox-security.test.ts`            |
| The host never runs `git` or repository code; patches are generated in TypeScript from engine-tracked edits only                                  | `src/engine/core/patch.ts`, `src/engine/pipeline.ts`             | `tests/pipeline/sandbox-boundary.test.ts`, `git-apply.test.ts`            |
| A fix is kept only if re-verification supports it; rejected fixes are rolled back                                                                 | `src/engine/core/verification.ts`                                | `tests/property/verification.test.ts`, `repair-invariants.test.ts`        |
| LLM edits cannot leave the workspace, touch lockfiles/CI/credentials, skip tests, force passes, or add npm lifecycle or pre/post hook scripts     | `src/engine/llm/paths.ts`, `src/engine/llm/integrity.ts`         | `tests/pipeline/adversarial-llm.test.ts`, `llm-integrity-context.test.ts` |
| The publish policy runs at job end, on every approve or retry, and in the worker immediately before any GitHub write                              | `src/server/publications.ts`, `src/server/publication-worker.ts` | `tests/unit/publish-gate.test.ts`                                         |
| Publishing creates only a new branch, commit, optional fork and a **draft** PR; no merge, approve, force-push or default-branch write path exists | `src/engine/publish/`                                            | `tests/unit/publisher.test.ts`, `github-rest.test.ts`                     |
| Owned jobs return 404 to other users; cancelling an anonymous job needs the creating browser's capability cookie                                  | `src/server/auth.ts`, `src/server/job-capability.ts`             | `tests/unit/authorization.test.ts`, `cancel-capability.test.ts`           |
| Timed-out containers are force-removed before the host touches the workspace again; workspaces are removed after every outcome                    | `src/sandbox/docker-sandbox.ts`, `src/worker/index.ts`           | `sandbox-security.test.ts`, `tests/unit/sandbox-cleanup.test.ts`          |
| Tokens are AES-256-GCM encrypted with the user id as associated data; OAuth state is random, HMAC-bound and single-use                            | `src/server/github/`                                             | `tests/unit/github-auth.test.ts`                                          |
| The worker refuses to start if networked sandbox steps can reach the database or cloud metadata (startup preflight)                               | `src/sandbox/network-exposure.ts`, `src/worker/index.ts`         | `tests/unit/network-exposure.test.ts`, `sandbox-security.test.ts`         |

Several Docker tests depend on Linux uid and permission semantics and are skipped on Windows and macOS. They run in the
Linux `docker` CI job.

## Vulnerabilities fixed in the security audit (commit `8534a02`)

The audit confirmed seven vulnerabilities: one high, four medium and two low. Each fix has a regression test that fails
without the fix.

| ID  | Severity | Issue                                                                                                                                                                        | Fix                                                                                                                                                                     |
| --- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H-1 | High     | A publication blocked by policy (partial or failed verification) could be retried into the queue, and the worker then opened a draft PR without evaluating the policy again. | The policy is re-evaluated from stored job evidence on approve and retry, and in the worker right before any GitHub write.                                              |
| M-1 | Medium   | Anyone who knew an anonymous job's id could cancel it, and those ids are listed publicly.                                                                                    | Anonymous jobs get a random capability in an `HttpOnly`, `SameSite=Strict` cookie; only its SHA-256 is stored (migration `20261220000000_anonymous_cancel_capability`). |
| M-2 | Medium   | The rate limit keyed on the leftmost, client-controlled `X-Forwarded-For` entry, so rotating that value bypassed it.                                                         | Key on the rightmost entry, which the closest proxy (or Next.js) writes.                                                                                                |
| M-3 | Medium   | Prompt injection could make the LLM add a `postinstall` (or other automatically run) script that would end up in the verified patch.                                         | Adding or changing npm lifecycle hooks and pre/post hooks is rejected.                                                                                                  |
| M-4 | Medium   | Install containers (bridge network) could reach host-published services such as the RepoRevive database via `host.docker.internal`, and the cloud metadata address.          | Startup preflight that refuses to run jobs while such addresses answer. This detects the problem; it does not firewall it (see below).                                  |
| L-1 | Low      | If `docker kill` failed after a timeout, the container kept running while the host continued to use the workspace.                                                           | `docker rm -f` before returning; the job fails if the container cannot be removed.                                                                                      |
| L-2 | Low      | Publication event messages and worker crash messages were stored without secret redaction.                                                                                   | Both pass through `redactSecrets`.                                                                                                                                      |

## Deployment requirements

The application does not configure the host firewall. Clone and dependency install need network access, and install
runs repository code (npm lifecycle scripts, `setup.py`). An operator who accepts repositories from other people must
provide the following.

1. **A dedicated Linux host or VM for the worker.** Docker access is root-equivalent.
2. **No route from containers to the host or private networks.** Containers on the default bridge (`docker0`,
   `172.17.0.0/16`) must not reach host services, other private addresses, or cloud metadata. An example for iptables,
   to be adapted to your network and tested before use:

   ```bash
   # Container -> host services (traffic to the host itself goes through INPUT, not FORWARD)
   iptables -I INPUT -i docker0 -j DROP
   # Container -> metadata and private networks (forwarded traffic; DOCKER-USER runs before Docker's own rules)
   iptables -I DOCKER-USER -i docker0 -d 169.254.0.0/16 -j DROP
   iptables -I DOCKER-USER -i docker0 -d 10.0.0.0/8 -j DROP
   iptables -I DOCKER-USER -i docker0 -d 172.16.0.0/12 -j DROP
   iptables -I DOCKER-USER -i docker0 -d 192.168.0.0/16 -j DROP
   # If your DNS resolver has a private address, allow it first, e.g.:
   # iptables -I DOCKER-USER -i docker0 -d 10.0.0.2 -p udp --dport 53 -j ACCEPT
   ```

   Also set `"icc": false` in `/etc/docker/daemon.json` so containers on the default bridge cannot reach each other.
   These rules have not been exercised by the project's automated tests. After applying them, start the worker: its
   preflight must pass without `SANDBOX_ALLOW_EXPOSED_SERVICES`.

3. **Cloud metadata.** On AWS, require IMDSv2 with a hop limit of 1. On other clouds, block `169.254.169.254` as above.
4. **Database.** Do not publish PostgreSQL to the Docker bridge or the host's external interfaces, and do not use the
   development credentials from `.env.example` in production.
5. **Reverse proxy.** Put the web app behind a proxy that appends the client address to `X-Forwarded-For`; otherwise
   clients can choose their own rate-limit key.
6. **Secrets.** Keep `DATABASE_URL`, `SESSION_SECRET`, `TOKEN_ENCRYPTION_KEY`, `GITHUB_APP_CLIENT_SECRET` and
   `LLM_API_KEY` in the environment or a secret store, never in the repository.

**Docker Desktop (Windows and macOS)** forwards `host.docker.internal` to ports the host publishes on 127.0.0.1, and
containers can reach other containers by IP. There is no supported way to firewall this from RepoRevive, so the worker
preflight fails there by design. `SANDBOX_ALLOW_EXPOSED_SERVICES=true` lets the worker start anyway. Use it only on a
single-user machine that processes repositories you trust, for example for local development or a supervised demo.

## Known limitations

- The preflight probes only the database and metadata addresses derived from configuration. It does not detect every
  reachable internal service, and it runs once at startup.
- The rate limiter is in memory and per process, and applies only to job creation.
- Anonymous jobs are readable by anyone who has their id, and they appear in the public recent-jobs list.
- Attempt rationales and diffs are stored as generated, without redaction.
- `JOB_TIMEOUT_MINUTES` is a budget, not a hard kill. Per-command timeouts still apply.
- Workspace disk usage is not capped; a repository can fill the disk that holds `REPOREVIVE_DATA_DIR`. Put it on a
  dedicated filesystem with a quota.
- Static security rules are pattern based. No findings does not mean the code is safe.
- The live GitHub publishing test (`tests/integration/github-live.test.ts`) needs real credentials and a disposable
  repository and is not run in CI.
