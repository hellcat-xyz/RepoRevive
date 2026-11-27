# Design — Repository Intelligence

## Modules (`src/engine/intel/`)

| File           | Responsibility                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------- |
| `types.ts`     | `Finding`, `Inventory`, `Architecture`, `RepairPlan`, `AgentRunRecord`, `IntelSummary`.         |
| `gitignore.ts` | Minimal, pure `.gitignore` matcher.                                                             |
| `inventory.ts` | Bounded walk through `Workspace`, classification, package managers, monorepo tools, frameworks. |
| `imports.ts`   | Per-language import extraction (TypeScript scanner for JS/TS). Pure on text.                    |
| `graph.ts`     | Resolution, module graph, SCC cycles, entry points, routes, models, test links, broken imports. |
| `secrets.ts`   | Secret rules and `redactSecrets(text)`.                                                         |
| `rules.ts`     | Security, bug-pattern and configuration rules (line based, comment-aware).                      |
| `lockfiles.ts` | Exact installed versions per ecosystem, `direct` flag.                                          |
| `osv-http.ts`  | `VulnerabilityDatabase` over OSV `querybatch` + `vulns/{id}` (zod-validated, bounded).          |
| `vulns.ts`     | Advisory → `Finding` + `vulnerable-dependency` issues, minimal fixed version.                   |
| `plan.ts`      | Pure planner (`buildRepairPlan`, `planRank`).                                                   |
| `analyze.ts`   | `analyzeRepository(ws, opts)` orchestrating the above with time/file budgets.                   |
| `status.ts`    | Re-scan of the final workspace → finding status.                                                |

The engine stays framework-free. The OSV client is a port implementation injected by the worker, like registries.

## Pipeline integration

- `analyze` stage: after project discovery, `analyzeRepository` runs (deep or inventory-only). Emits `intel`
  and `finding` events, records `AgentRun`s (`intelligence`, `bug-hunter`), persists via optional
  `JobReporter.saveIntel / saveFindings / saveAgentRun`.
- Vulnerable dependency issues are produced by a per-project `extraIssues` hook on the `Verifier`, using a
  cached advisory lookup, so re-verification after a version bump re-checks the new lockfile.
- `diagnose` stage: planner runs over baseline issues + findings (`planner` AgentRun).
- Repair loop: `sortIssues` delegates to `planRank`. Before each apply, budgets (files, patch bytes) are
  checked. Each verification records a `verifier` AgentRun.
- `autoRepair=false` skips the repair stage.
- After final verification, findings are re-scanned against the final workspace; status becomes `fixed`
  when the finding is gone and a kept change touched its file or dependency.
- Report gets `intel` (summary, coverage, findings, plan, agents, llm usage).

## LLM

- `LlmClient.reviewEdits?(req)` (optional) and `usage?()`. `BudgetedLlm` wraps any client and enforces
  request/token budgets. `OpenAiCompatibleClient` reports `usage` from the API response.
- `llm-source-fix`: schema accepts `{path, search, replace}` or `{path, content}`; prompt includes repo summary,
  neighbours and findings; after materialization, the reviewer is called; fail closed.
- `StrategyContext.agent?(record)` lets strategies record developer/reviewer runs.

## Database

Migration `20261210000000_repository_intelligence`: tables `RepositoryIntel`, `Finding`, `AgentRun`; columns
`Resurrection.deepAnalysis`, `Resurrection.autoRepair` (defaults true, existing rows unaffected).

## Security notes

- Analysis only reads through `Workspace`; nothing from the repository runs on the host.
- `redactSecrets` wraps the event sink (log messages) and the LLM context.
- OSV requests carry only ecosystem, package name and version; names are validated before sending.
