# Changelog

## v1.0.0-kiroween (2026-12-04)

The test release for the Kiroween 2026 judges. Application behaviour and visual design are unchanged from commit
`d1708a0`. Start with [JUDGES.md](JUDGES.md).

### Added

- Public demonstration repository [`hellcat-xyz/graveyard-greeter`](https://github.com/hellcat-xyz/graveyard-greeter): the `demo/peer-conflict-app` fixture with a README and an MIT license. It is an intentionally broken fixture, not an abandoned project.
- `JUDGES.md`: installation from scratch with a fresh database, the controlled demonstration and its expected
  results, the Docker Desktop networking limitation, and the recommended Linux setup.
- `npm run release:package` (`scripts/package-release.mjs`) builds `release/reporevive-v<version>.zip` with a SHA-256
  file and a file list. The archive holds only files git would track, and IDE metadata is left out. The script fails
  if a `.env` file, `node_modules`, build output, database files or a credential-like string ends up in the archive.
- `REPOREVIVE_DB_PORT` sets the host port of the Compose database (default `55432`, still bound to `127.0.0.1`).

### Unchanged by design

- Deterministic repairs run by default. The LLM strategy runs only when `LLM_API_KEY` is set.
- Patch-only output is the default. GitHub publishing stays off unless every `GITHUB_APP_*`, `SESSION_SECRET` and
  `TOKEN_ENCRYPTION_KEY` value is set.
- Every security check stays enabled, including the worker's network preflight. On Docker Desktop that preflight
  fails by design; `SANDBOX_ALLOW_EXPOSED_SERVICES=true` is a documented, per-operator opt-in (see
  [JUDGES.md](JUDGES.md#5-docker-desktop-networking-limitation-and-the-safe-linux-setup)).

### Known limitations

See [README.md](README.md#limitations) and [SECURITY.md](SECURITY.md#known-limitations). In short: Node.js is the only
ecosystem with a repair exercised end to end in real containers, there is no egress firewall in code, and several
Docker tests skip themselves outside Linux.

`npm audit` reports 15 advisories (3 critical, 4 high, 8 moderate), all in development and tooling packages: Vitest
and tinypool, cross-spawn through cross-env and ESLint, typescript-eslint, and the Prisma CLI's `@prisma/config`,
`effect` and `deepmerge-ts`. Fixing most of them needs major upgrades (Vitest 5, Prisma 7), which are out of scope
for this release.

### Release verification (2026-12-04)

Checked from the extracted zip in a new folder on Windows 11 with Docker Desktop 29.10.1, Node 26.14 and npm 11.21.
The release used its own Compose project on port 55433. The existing development database was not touched.

| Check                                                           | Result                                                                  |
| --------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `npm ci`                                                        | Passed (exit 0, with the audit and install-scripts warnings above)      |
| `docker compose -p reporevive-kiroween up -d --wait db`         | Passed. Fresh volume `reporevive-kiroween_pgdata`                       |
| `npm run db:deploy`                                             | Passed. All 5 migrations applied                                        |
| `npm run typecheck`, `lint`, `format:check`                     | Passed                                                                  |
| `npm test`                                                      | Passed. 443 tests, 21 skipped (opt-in database, Docker and live tests)  |
| `npm run build`, then `npm start`                               | Passed. `/` returned 200 and `/api/github/status` showed publishing off |
| `npm run worker` with no opt-in                                 | Refused to start as designed (`host.docker.internal:55433` reachable)   |
| `npm run worker` with `SANDBOX_ALLOW_EXPOSED_SERVICES=true`     | Started. Printed the WARNING and `ready (... AI agents off ...)`        |
| Demo fixture in real Docker (`demo-fixture.test.ts`)            | Passed. ERESOLVE baseline, `.npmrc` VERIFIED, REVIVED, patch applies    |
| All Docker integration tests                                    | Passed. 23 tests, 6 skipped (Linux uid semantics)                       |
| `npm run test:e2e` (Playwright, desktop and mobile)             | Passed. 18 tests                                                        |
| Live job through the web app and worker: `request/request`      | PARTIALLY_REVIVED. `.npmrc` VERIFIED, final install passed, test failed |
| Live job for `hellcat-xyz/graveyard-greeter` through the web UI | REVIVED in 21.5 s. ERESOLVE baseline, `.npmrc` VERIFIED, patch applies  |
| Linux VM firewall setup in JUDGES.md section 5                  | Not tested                                                              |
