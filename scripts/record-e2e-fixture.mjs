#!/usr/bin/env node
/**
 * Records a finished, real resurrection from a running RepoRevive server into e2e/fixtures/<name>/ so the
 * browser tests can replay it deterministically. Only the public API is used (snapshot, SSE events, artifacts).
 *
 *   node scripts/record-e2e-fixture.mjs <jobId> <name> [baseUrl]
 *
 * Debug-level log lines are dropped to keep the fixture small; every other event is kept verbatim.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [jobId, name, base = 'http://localhost:3000'] = process.argv.slice(2);
if (!jobId || !/^[a-z0-9]{20,40}$/.test(jobId) || !name || !/^[a-z0-9-]+$/.test(name)) {
  console.error('usage: node scripts/record-e2e-fixture.mjs <jobId> <fixture-name> [baseUrl]');
  process.exit(2);
}
const api = `${base}/api/resurrections/${jobId}`;

async function get(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

const snapshot = JSON.parse(await get(api));
if (!['COMPLETED', 'FAILED', 'CANCELLED'].includes(snapshot.status))
  throw new Error(`job ${jobId} is ${snapshot.status}; record a finished job`);

// The SSE stream ends with `event: end` for finished jobs.
const sse = await get(`${api}/events`);
const events = sse
  .split('\n\n')
  .map((block) => block.split('\n').find((l) => l.startsWith('data: ')))
  .filter(Boolean)
  .map((l) => JSON.parse(l.slice('data: '.length)))
  .filter((e) => e && typeof e.seq === 'number' && !(e.type === 'log' && e.level === 'debug'));

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'e2e', 'fixtures', name);
await mkdir(dir, { recursive: true });
await writeFile(path.join(dir, 'snapshot.json'), JSON.stringify(snapshot, null, 2) + '\n');
await writeFile(path.join(dir, 'events.json'), JSON.stringify(events, null, 2) + '\n');
await writeFile(path.join(dir, 'report.md'), await get(`${api}/report?format=md`));
await writeFile(path.join(dir, 'report.json'), await get(`${api}/report?format=json`));
if (snapshot.hasPatch) await writeFile(path.join(dir, 'revived.patch'), await get(`${api}/patch`));
await writeFile(
  path.join(dir, 'SOURCE.md'),
  `# Recorded run\n\nReal RepoRevive run of ${snapshot.repoUrl} at commit \`${snapshot.commitSha}\`, recorded ` +
    `${new Date().toISOString().slice(0, 10)} with \`scripts/record-e2e-fixture.mjs\`.\n\n` +
    `Result: ${snapshot.status} / ${snapshot.health}. The browser tests replay these files through mocked API ` +
    `routes; they test the UI, not the repair engine.\n`,
);
console.info(`recorded ${events.length} events for ${snapshot.owner}/${snapshot.name} into ${dir}`);
