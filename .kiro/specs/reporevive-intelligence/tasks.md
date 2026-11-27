# Tasks — Repository Intelligence

- [x] 1. Types, gitignore matcher, inventory with limits and exclusions (I1)
- [x] 2. Import extraction and architecture graph, broken imports, cycles (I2)
- [x] 3. Secrets with redaction, security/bug/config rules (I3.2, I3.3, I3.5, I3.6)
- [x] 4. Lockfile versions, OSV port and client, vulnerable-dependency issues (I3.4)
- [x] 5. npm and Python vulnerable-dependency strategies (I4)
- [x] 6. Planner (I5)
- [x] 7. LLM budget, reviewer agent, whole-file edits, richer context (I6)
- [x] 8. Pipeline integration, events, agent runs, job options, report section (I6, I7)
- [x] 9. Prisma models, migration, reporter, API snapshot (I8)
- [x] 10. UI: options, intelligence panel, findings, plan, agents, report (I9)
- [x] 11. Tests: unit, property, pipeline (fake sandbox, fake OSV, fake LLM)
- [x] 12. Docs: README, .env.example, steering host-network rule

## Notes

- Clients without `reviewEdits` (test fakes, older clients) skip the review step; the shipped OpenAI-compatible client always reviews.
- Worker recovery: a running job whose worker died is restarted once from a fresh clone (`retryCount`), then failed.
- Integrity check extended: an AI edit may not reduce the number of assertions in a test file.
