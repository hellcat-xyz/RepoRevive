# RepoRevive report: request/request

**Health:** PARTIALLY REVIVED  
**Commit:** 3c0cddc7c8eb60b470e9519da85896ed7ee0081e (2020-02-11)  
**Runtime:** node:22 → node:22  
**Detected:** npm (confidence 0.80; package.json, build/test scripts)  
**Generated:** 2026-12-01T14:46:30.194Z

> Partially revived. 1 verified fix improved the repository, but some steps still fail.

## Verification

| Step | Baseline | Final |
|---|---|---|
| install | ❌ failed | ✅ passed |
| build | ⏭️ skipped (not-applicable) | ⏭️ skipped (not-applicable) |
| test | ⏭️ skipped (blocked) | ❌ failed |

**Verification coverage:** failing (not functionally tested)
- The project has no build/compile step that could be checked.
- At least one verification step still fails.

## Additional checks

Type check, lint and vet results are reported here; they did not decide whether a fix was kept. A skipped, blocked or not-run check is not a pass.

| Project | Check | Baseline | Final | |
|---|---|---|---|---|
| (root) | Lint (lint script) | ⛔ blocked | ✅ passed | improved |

## What killed it

- ✅ **Peer dependency conflict (npm 7+ strict peer resolution)** (install). npm 7 and later treat conflicting peer dependency ranges as a hard error. Older projects installed fine under npm 6, which only warned.

## Repair attempts

### 1. Restore npm 6 peer-dependency behaviour (.npmrc legacy-peer-deps) — `VERIFIED`

npm 7+ refuses to install when peer dependency ranges conflict. The project predates that rule, so `legacy-peer-deps=true` reproduces the resolution its authors originally used without changing any versions.

_Verification:_ Now passing: install.

Files: `.npmrc`

### 2. Manual follow-up: The test suite failed — `SUGGESTED`

The test suite ran and reported failing tests. RepoRevive never removes or skips tests to make them pass. Review the failing tests: they may reveal real regressions from dependency drift.

_Verification:_ Not applied: no automatic fix could be verified for this issue.

## Modified files

- `.npmrc` (added, +1/-0)

## Remaining issues

- **The test suite failed** (test). Review the failing tests: they may reveal real regressions from dependency drift.

## Recommendations

- Align the conflicting packages to versions whose peer ranges overlap, then remove legacy-peer-deps.
- Review the failing tests: they may reveal real regressions from dependency drift.

## Warnings

- Deprecated: tap@0.1.4: Versions of tap before v18 are no longer maintained. Please upgrade.
- Deprecated: sprintf@0.1.5: The sprintf package is deprecated in favor of sprintf-js.
- Deprecated: resolve-url@0.2.1: https://github.com/lydell/resolve-url#deprecated
- Deprecated: urix@0.1.0: Please see https://github.com/lydell/urix#deprecated
- Deprecated: source-map-url@0.4.1: See https://github.com/lydell/source-map-url#deprecated
- Deprecated: date-format@1.2.0: 1.x is no longer supported. Please upgrade to 4.x or higher.
- Deprecated: path-dirname@1.0.2: Package no longer supported. Contact Support at https://www.npmjs.com/support for more info.
- Deprecated: glob@7.2.3: Old versions of glob are not supported, and contain widely publicized security vulnerabilities, which have been fixed in the current version. Please update. Support for old versions may be purchased (at exorbitant rates) by contacting i@izs.me
- Deprecated: inflight@1.0.6: This module is not supported, and leaks memory. Do not use it. Check out lru-cache if you want a good and tested way to coalesce async requests by a key value, which is much more comprehensive and powerful.
- Deprecated: rimraf@2.7.1: Rimraf versions prior to v4 are no longer supported
- Deprecated: source-map-resolve@0.5.3: See https://github.com/lydell/source-map-resolve#deprecated
- Deprecated: har-validator@5.1.5: this library is no longer supported
- Deprecated: rimraf@2.6.3: Rimraf versions prior to v4 are no longer supported
- Deprecated: glob@5.0.15: Old versions of glob are not supported, and contain widely publicized security vulnerabilities, which have been fixed in the current version. Please update. Support for old versions may be purchased (at exorbitant rates) by contacting i@izs.me
- Deprecated: circular-json@0.5.9: CircularJSON is in maintenance only, flatted is its successor.
- Deprecated: circular-json@0.3.3: CircularJSON is in maintenance only, flatted is its successor.
- Deprecated: karma-phantomjs-launcher@1.0.4: PhantomJS development have stopped, use puppeteer or similar
- Deprecated: phantomjs-prebuilt@2.1.16: this package is now deprecated
- Deprecated: streamroller@0.7.0: 0.x is no longer supported. Please upgrade to 3.x or higher.
- Deprecated: argv@0.0.2: Package no longer supported. Contact Support at https://www.npmjs.com/support for more info.
- Deprecated: uuid@3.4.0: uuid@10 and below is no longer supported.  For ESM codebases, update to uuid@latest.  For CommonJS codebases, use uuid@11 (but be aware this version will likely be deprecated in 2028).
- Deprecated: request@2.88.2: request has been deprecated, see https://github.com/request/request/issues/3142
- Deprecated: log4js@3.0.6: 3.x is no longer supported. Please upgrade to 6.x or higher.
- Deprecated: istanbul@0.4.5: This module is no longer maintained, try this instead:
- Deprecated: npm i nyc
- Deprecated: Visit https://istanbul.js.org/integrations for other alternatives.
- Deprecated: uuid@8.3.2: uuid@10 and below is no longer supported.  For ESM codebases, update to uuid@latest.  For CommonJS codebases, use uuid@11 (but be aware this version will likely be deprecated in 2028).
- Deprecated: eslint@3.18.0: This version is no longer supported. Please see https://eslint.org/version-support for other options.
- Deprecated: core-js@2.6.12: core-js@<3.23.3 is no longer maintained and not recommended for usage due to the number of issues. Because of the V8 engine whims, feature detection in old core-js versions could cause a slowdown up to 100x even if nothing is polyfilled. Some versions have web compatibility issues. P

---

Only fixes marked `VERIFIED` or `VERIFIED_STATIC` are included in the patch. Apply it with `git apply <file>.patch`.
