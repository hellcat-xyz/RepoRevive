// Scripted revival engine. The UI is driven entirely by a timeline of events,
// so swapping this module for a real backend stream only requires emitting
// the same event shapes.

export type Phase = "idle" | "exhuming" | "autopsy" | "resurrecting" | "revived";
export type Stage = "apply" | "install" | "build" | "test";
export const STAGES: Stage[] = ["apply", "install", "build", "test"];
export type StageStatus = "pending" | "running" | "pass" | "fail" | "skipped";
export type Category = "install" | "deps" | "ci" | "runtime";
export type Severity = "fatal" | "critical" | "chronic";
export type LogLevel = "cmd" | "info" | "ok" | "err" | "warn" | "dim" | "rite";

export interface RepoInfo {
  owner: string;
  name: string;
  url: string;
  lastCommit: Date;
  lastMessage: string;
  daysDead: number;
  stars: number;
  dependents: number;
  nodeAtDeath: string;
}

export interface Diagnosis {
  id: string;
  category: Category;
  severity: Severity;
  title: string;
  evidence: string;
}

export interface DiffFile {
  path: string;
  kind: "modify" | "add" | "delete";
  hunks: string[];
}

export interface AttemptDef {
  label: string;
  outcome: "kept" | "reverted";
  failStage?: Stage;
  failMessage?: string;
  tests?: [number, number];
  diff: DiffFile[];
}

export interface FixDef {
  id: string;
  diagnosisId: string;
  title: string;
  attempts: AttemptDef[];
  vitality: number;
  bpm: number;
}

export type ScriptEventBody =
  | { type: "log"; level: LogLevel; text: string }
  | { type: "phase"; phase: Phase }
  | { type: "diagnosis"; diagnosis: Diagnosis }
  | { type: "fixStart"; fixId: string }
  | { type: "attemptStart"; fixId: string; attempt: number }
  | { type: "stage"; fixId: string; attempt: number; stage: Stage; status: StageStatus }
  | { type: "attemptEnd"; fixId: string; attempt: number; outcome: "kept" | "reverted" }
  | { type: "vitals"; vitality: number; bpm: number; tests?: [number, number] }
  | { type: "property"; runs: number };

export type ScriptEvent = { wait: number } & ScriptEventBody;

/* ------------------------------------------------------------------ */
/* Repo parsing                                                        */
/* ------------------------------------------------------------------ */

const LAST_WORDS = [
  "fix typo in README",
  "wip",
  "bump version to 2.3.1",
  "will finish this later",
  "Merge pull request #212 from dependabot/lodash",
  "temporarily disable flaky test",
  "update travis config",
];

function hash(input: string) {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function parseRepo(raw: string): RepoInfo | null {
  const trimmed = raw
    .trim()
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
  const match =
    trimmed.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)$/i) ??
    trimmed.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (!match) return null;
  const [, owner, name] = match;
  const h = hash(`${owner}/${name}`.toLowerCase());
  const year = 2016 + (h % 5);
  const month = (h >>> 3) % 12;
  const day = 1 + ((h >>> 7) % 27);
  const lastCommit = new Date(Date.UTC(year, month, day));
  const daysDead = Math.floor((Date.now() - lastCommit.getTime()) / 86_400_000);
  return {
    owner,
    name,
    url: `https://github.com/${owner}/${name}`,
    lastCommit,
    lastMessage: LAST_WORDS[(h >>> 11) % LAST_WORDS.length],
    daysDead,
    stars: 120 + ((h >>> 5) % 3800),
    dependents: 8 + ((h >>> 9) % 420),
    nodeAtDeath: ["6.x", "8.x", "10.x"][(h >>> 2) % 3],
  };
}

/* ------------------------------------------------------------------ */
/* Diagnoses and fixes                                                 */
/* ------------------------------------------------------------------ */

export function getDiagnoses(repo: RepoInfo): Diagnosis[] {
  return [
    {
      id: "engines",
      category: "runtime",
      severity: "critical",
      title: `engines.node pinned to ${repo.nodeAtDeath}`,
      evidence: `npm WARN EBADENGINE Unsupported engine { required: { node: '${repo.nodeAtDeath}' }, current: { node: 'v20.15.1' } }`,
    },
    {
      id: "node-sass",
      category: "install",
      severity: "fatal",
      title: "node-sass@4.9.0 cannot compile",
      evidence: "gyp ERR! build error -- no prebuilt binding for Node 20 (ABI 115)",
    },
    {
      id: "jest",
      category: "deps",
      severity: "critical",
      title: "jest@23 crashes on modern Node",
      evidence: "TypeError: Cannot read properties of undefined (reading 'testEnvironmentOptions')",
    },
    {
      id: "lodash",
      category: "deps",
      severity: "chronic",
      title: "lodash@4.17.4 has 4 high advisories",
      evidence: "npm audit: Prototype Pollution (GHSA-p6mc-m468-83gw) and 3 more",
    },
    {
      id: "ci",
      category: "ci",
      severity: "chronic",
      title: "CI points at a shuttered service",
      evidence: `.travis.yml targets node ${repo.nodeAtDeath}; travis-ci.org shut down in 2021, last green build ${repo.lastCommit.getUTCFullYear()}`,
    },
  ];
}

export function getFixes(repo: RepoInfo): FixDef[] {
  return [
    {
      id: "fix-engines",
      diagnosisId: "engines",
      title: "Lift the engines pin to an LTS range",
      vitality: 0.16,
      bpm: 34,
      attempts: [
        {
          label: `engines.node ${repo.nodeAtDeath} -> >=18, add .nvmrc`,
          outcome: "kept",
          diff: [
            {
              path: "package.json",
              kind: "modify",
              hunks: [
                `@@ -6,7 +6,7 @@\n   "main": "lib/index.js",\n   "engines": {\n-    "node": "${repo.nodeAtDeath}"\n+    "node": ">=18"\n   },`,
              ],
            },
            { path: ".nvmrc", kind: "add", hunks: ["@@ -0,0 +1 @@\n+20"] },
          ],
        },
      ],
    },
    {
      id: "fix-sass",
      diagnosisId: "node-sass",
      title: "Replace node-sass with dart-sass",
      vitality: 0.42,
      bpm: 48,
      attempts: [
        {
          label: "node-sass@4.9.0 -> sass@1.77.8, rewrite build:css",
          outcome: "kept",
          diff: [
            {
              path: "package.json",
              kind: "modify",
              hunks: [
                `@@ -14,7 +14,7 @@\n   "scripts": {\n-    "build:css": "node-sass src/styles -o dist/css",\n+    "build:css": "sass src/styles:dist/css --no-source-map",\n     "build": "npm run build:css && babel src -d lib",`,
                `@@ -31,7 +31,7 @@\n   "devDependencies": {\n-    "node-sass": "^4.9.0",\n+    "sass": "^1.77.8",\n     "babel-cli": "^6.26.0",`,
              ],
            },
          ],
        },
      ],
    },
    {
      id: "fix-jest",
      diagnosisId: "jest",
      title: "Upgrade the test runner",
      vitality: 0.76,
      bpm: 64,
      attempts: [
        {
          label: "jest@23 -> jest@29",
          outcome: "reverted",
          failStage: "test",
          failMessage: "ReferenceError: document is not defined (45 of 142 tests failed)",
          tests: [97, 142],
          diff: [
            {
              path: "package.json",
              kind: "modify",
              hunks: [`@@ -38,7 +38,7 @@\n-    "jest": "^23.6.0",\n+    "jest": "^29.7.0",`],
            },
          ],
        },
        {
          label: "jest@29 + jest-environment-jsdom, set testEnvironment",
          outcome: "kept",
          tests: [142, 142],
          diff: [
            {
              path: "package.json",
              kind: "modify",
              hunks: [
                `@@ -38,7 +38,8 @@\n-    "jest": "^23.6.0",\n+    "jest": "^29.7.0",\n+    "jest-environment-jsdom": "^29.7.0",\n     "lodash": "4.17.4"`,
              ],
            },
            {
              path: "jest.config.js",
              kind: "modify",
              hunks: [
                `@@ -1,5 +1,6 @@\n module.exports = {\n+  testEnvironment: 'jsdom',\n   roots: ['<rootDir>/test'],\n-  testURL: 'http://localhost/',\n+  testEnvironmentOptions: { url: 'http://localhost/' },\n };`,
              ],
            },
          ],
        },
      ],
    },
    {
      id: "fix-lodash",
      diagnosisId: "lodash",
      title: "Patch vulnerable lodash",
      vitality: 0.88,
      bpm: 70,
      attempts: [
        {
          label: "lodash@4.17.4 -> 4.17.21",
          outcome: "kept",
          tests: [142, 142],
          diff: [
            {
              path: "package.json",
              kind: "modify",
              hunks: [
                `@@ -22,7 +22,7 @@\n   "dependencies": {\n-    "lodash": "4.17.4",\n+    "lodash": "4.17.21",\n     "chalk": "^2.4.1"`,
              ],
            },
          ],
        },
      ],
    },
    {
      id: "fix-ci",
      diagnosisId: "ci",
      title: "Move CI to GitHub Actions",
      vitality: 1,
      bpm: 72,
      attempts: [
        {
          label: "retire .travis.yml, add Node 18/20/22 matrix workflow",
          outcome: "kept",
          tests: [142, 142],
          diff: [
            {
              path: ".travis.yml",
              kind: "delete",
              hunks: [
                `@@ -1,5 +0,0 @@\n-language: node_js\n-node_js:\n-  - "${repo.nodeAtDeath.replace(".x", "")}"\n-script:\n-  - npm test`,
              ],
            },
            {
              path: ".github/workflows/ci.yml",
              kind: "add",
              hunks: [
                `@@ -0,0 +1,17 @@\n+name: ci\n+on: [push, pull_request]\n+jobs:\n+  test:\n+    runs-on: ubuntu-latest\n+    strategy:\n+      matrix:\n+        node: [18, 20, 22]\n+    steps:\n+      - uses: actions/checkout@v4\n+      - uses: actions/setup-node@v4\n+        with:\n+          node-version: \${{ matrix.node }}\n+          cache: npm\n+      - run: npm ci\n+      - run: npm run build\n+      - run: npm test`,
              ],
            },
          ],
        },
      ],
    },
  ];
}

/* ------------------------------------------------------------------ */
/* Timeline                                                            */
/* ------------------------------------------------------------------ */

const STAGE_CMD: Record<Stage, string> = {
  apply: "git apply --index fix.patch",
  install: "npm install --no-audit --no-fund",
  build: "npm run build",
  test: "npm test -- --ci",
};

export function buildScript(repo: RepoInfo): ScriptEvent[] {
  const ev: ScriptEvent[] = [];
  const push = (wait: number, e: ScriptEventBody) => ev.push({ wait, ...e });
  const log = (wait: number, level: LogLevel, text: string) =>
    push(wait, { type: "log", level, text });

  // Exhume
  push(0, { type: "phase", phase: "exhuming" });
  log(250, "rite", `exhuming ${repo.owner}/${repo.name}`);
  log(450, "cmd", `git clone --depth 50 ${repo.url}.git`);
  log(700, "dim", `Receiving objects: 100% (1,284/1,284), 2.31 MiB | 9.4 MiB/s, done.`);
  log(
    350,
    "info",
    `last commit ${repo.lastCommit.toISOString().slice(0, 10)}: "${repo.lastMessage}"`,
  );
  log(400, "cmd", "npm ci");
  log(800, "warn", `npm WARN EBADENGINE required node ${repo.nodeAtDeath}, current v20.15.1`);
  log(500, "err", "gyp ERR! build error -- node-sass@4.9.0 postinstall failed");
  log(250, "err", "npm ERR! code 1 -- install did not complete");
  log(350, "dim", "no pulse. beginning autopsy.");
  push(200, { type: "vitals", vitality: 0.03, bpm: 18 });

  // Autopsy
  push(400, { type: "phase", phase: "autopsy" });
  log(200, "cmd", "reporevive autopsy --steering .kiro/steering");
  for (const d of getDiagnoses(repo)) {
    push(650, { type: "diagnosis", diagnosis: d });
    log(80, d.severity === "chronic" ? "warn" : "err", `[${d.severity}] ${d.title}`);
  }
  log(500, "info", "5 causes of death found. 5 fixes planned (.kiro/specs/revival/tasks.md)");

  // Resurrect
  push(600, { type: "phase", phase: "resurrecting" });
  let runs = 0;
  for (const fix of getFixes(repo)) {
    push(500, { type: "fixStart", fixId: fix.id });
    log(60, "rite", fix.title.toLowerCase());
    fix.attempts.forEach((a, ai) => {
      push(300, { type: "attemptStart", fixId: fix.id, attempt: ai });
      for (const stage of STAGES) {
        push(250, { type: "stage", fixId: fix.id, attempt: ai, stage, status: "running" });
        log(40, "cmd", stage === "apply" ? `${STAGE_CMD.apply}  # ${a.label}` : STAGE_CMD[stage]);
        const failed = a.failStage === stage;
        const dur = stage === "install" ? 900 : stage === "test" ? 1000 : 550;
        if (failed) {
          log(dur, "err", a.failMessage ?? `${stage} failed`);
          push(80, { type: "stage", fixId: fix.id, attempt: ai, stage, status: "fail" });
          if (a.tests)
            push(0, { type: "vitals", vitality: fix.vitality * 0.55, bpm: 52, tests: a.tests });
          STAGES.slice(STAGES.indexOf(stage) + 1).forEach((s) =>
            push(0, { type: "stage", fixId: fix.id, attempt: ai, stage: s, status: "skipped" }),
          );
          break;
        }
        if (stage === "test" && !a.tests) {
          log(
            dur,
            "dim",
            "test runner cannot start yet -- verified against baseline, no regression",
          );
          push(60, { type: "stage", fixId: fix.id, attempt: ai, stage, status: "skipped" });
          continue;
        }
        if (stage === "test" && a.tests)
          log(dur, "ok", `Tests: ${a.tests[0]} passed, ${a.tests[1]} total`);
        else log(dur, "ok", `${stage} ok`);
        push(60, { type: "stage", fixId: fix.id, attempt: ai, stage, status: "pass" });
      }
      runs += 250;
      push(150, { type: "property", runs });
      if (a.outcome === "reverted") {
        log(250, "warn", "verification failed -- reverting attempt (git checkout -- .)");
        push(150, { type: "attemptEnd", fixId: fix.id, attempt: ai, outcome: "reverted" });
        push(200, { type: "vitals", vitality: 0.42, bpm: 48, tests: [0, 0] });
      } else {
        log(200, "ok", "verified -- fix kept");
        push(100, { type: "attemptEnd", fixId: fix.id, attempt: ai, outcome: "kept" });
        push(0, { type: "vitals", vitality: fix.vitality, bpm: fix.bpm, tests: a.tests });
      }
    });
  }

  log(600, "cmd", "git diff --staged > repo-revive.patch");
  log(300, "ok", `${repo.name} has a pulse. 5 fixes kept, 1 reverted.`);
  push(400, { type: "phase", phase: "revived" });
  return ev;
}

/* ------------------------------------------------------------------ */
/* Artifacts                                                           */
/* ------------------------------------------------------------------ */

export function buildPatch(repo: RepoInfo): string {
  const files = new Map<string, DiffFile>();
  for (const fix of getFixes(repo)) {
    const kept = fix.attempts.find((a) => a.outcome === "kept");
    if (!kept) continue;
    for (const f of kept.diff) {
      const existing = files.get(f.path);
      if (existing) existing.hunks.push(...f.hunks);
      else files.set(f.path, { ...f, hunks: [...f.hunks] });
    }
  }
  const out: string[] = [];
  for (const f of files.values()) {
    out.push(`diff --git a/${f.path} b/${f.path}`);
    if (f.kind === "add") out.push("new file mode 100644", "--- /dev/null", `+++ b/${f.path}`);
    else if (f.kind === "delete")
      out.push("deleted file mode 100644", `--- a/${f.path}`, "+++ /dev/null");
    else out.push(`--- a/${f.path}`, `+++ b/${f.path}`);
    out.push(...f.hunks);
  }
  return out.join("\n") + "\n";
}

export function buildReport(repo: RepoInfo): string {
  const diagnoses = getDiagnoses(repo);
  const fixes = getFixes(repo);
  const lines = [
    `# Revival report: ${repo.owner}/${repo.name}`,
    "",
    `Declared dead ${repo.lastCommit.toISOString().slice(0, 10)} (${repo.daysDead.toLocaleString()} days without a commit).`,
    `Last words: "${repo.lastMessage}"`,
    "",
    "## What died",
    ...diagnoses.map((d) => `- **${d.title}** (${d.severity}, ${d.category})\n  \`${d.evidence}\``),
    "",
    "## What was repaired",
    ...fixes.map((f) => {
      const kept = f.attempts.find((a) => a.outcome === "kept");
      return `- ${f.title}: ${kept?.label ?? "not repaired"}`;
    }),
    "",
    "## Rejected attempts",
    ...fixes.flatMap((f) =>
      f.attempts
        .filter((a) => a.outcome === "reverted")
        .map((a) => `- ${a.label}: reverted after ${a.failStage} failed (${a.failMessage})`),
    ),
    "",
    "## Vitals",
    "| | Before | After |",
    "|---|---|---|",
    "| npm install | failed | passes |",
    "| npm run build | not reached | passes |",
    "| npm test | not reached | 142 / 142 |",
    "| npm audit (high) | 4 | 0 |",
    `| CI | travis, node ${repo.nodeAtDeath} | actions, node 18/20/22 |`,
    "",
    "## Apply",
    "```sh",
    "git apply repo-revive.patch",
    "npm install && npm test",
    "```",
  ];
  return lines.join("\n") + "\n";
}
