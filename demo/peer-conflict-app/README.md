# graveyard-greeter (RepoRevive demo fixture)

A deliberately small project that reproduces a real, common failure: it was written for npm 6, where peer
dependency conflicts only produced a warning. `react-dom@16.14.0` declares `peer react@^16.14.0`, but the app
depends on `react@17.0.2`. On npm 7 and later (Node 15+), `npm install` stops with `ERESOLVE`.

Expected RepoRevive outcome (checked by `tests/integration/demo-fixture.test.ts` with real Docker):

| Stage    | Result                                                                                |
| -------- | ------------------------------------------------------------------------------------- |
| Detect   | Node.js / npm, runtime `node:22`, no lockfile                                         |
| Baseline | install **failed** (`npm error code ERESOLVE`), build and test **blocked**            |
| Diagnose | `peer-conflict`: Peer dependency conflict (npm 7+ strict peer resolution)             |
| Repair   | `npmrc-legacy-peer-deps` adds `.npmrc` with `legacy-peer-deps=true` (config, level 1) |
| Verify   | install, build and test **pass** in the sandbox; fix labelled **verified (runtime)**  |
| Report   | health `REVIVED`, coverage `full`, patch adds one file: `.npmrc`                      |

The fixture is not a real abandoned project. Its public copy is
[`hellcat-xyz/graveyard-greeter`](https://github.com/hellcat-xyz/graveyard-greeter); submit that URL in the web UI
(see the RepoRevive `JUDGES.md`).
