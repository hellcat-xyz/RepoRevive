import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page, Route } from '@playwright/test';

/**
 * Replays a recorded real run (see e2e/fixtures/<name>/SOURCE.md) through mocked API routes. These are UI
 * tests: they prove the pages render real engine output correctly, not that the engine repairs anything.
 */
export interface RecordedEvent {
  seq: number;
  type: string;
  level: string;
  message: string;
  data: Record<string, unknown> | null;
  ts: string;
}

export interface Fixture {
  snapshot: Record<string, unknown> & { id: string; owner: string; name: string; hasPatch: boolean };
  events: RecordedEvent[];
  reportMd: string;
  reportJson: string;
  patch: string | null;
}

export function loadFixture(name: string): Fixture {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', name);
  const read = (f: string) => readFileSync(path.join(dir, f), 'utf8');
  const snapshot = JSON.parse(read('snapshot.json')) as Fixture['snapshot'];
  let patch: string | null = null;
  try {
    patch = read('revived.patch');
  } catch {
    patch = null;
  }
  return {
    snapshot,
    events: JSON.parse(read('events.json')) as RecordedEvent[],
    reportMd: read('report.md'),
    reportJson: read('report.json'),
    patch,
  };
}

/** The same job as it looked while the repair stage was running: no report, no attempts, no patch yet. */
export function inProgress(f: Fixture): Fixture {
  const repairStart = f.events.find((e) => e.type === 'stage' && e.data?.stage === 'repair');
  const cutoff = repairStart ? repairStart.seq : f.events[Math.floor(f.events.length / 2)]!.seq;
  return {
    ...f,
    snapshot: {
      ...f.snapshot,
      status: 'REPAIRING',
      health: 'REPAIRING',
      currentStage: 'repair',
      finishedAt: null,
      report: null,
      attempts: [],
      hasPatch: false,
    },
    events: f.events.filter((e) => e.seq <= cutoff),
  };
}

function sse(events: RecordedEvent[], after: number, end: boolean): string {
  const body = events
    .filter((e) => e.seq > after)
    .map((e) => `id: ${e.seq}\nevent: message\ndata: ${JSON.stringify(e)}\n\n`)
    .join('');
  return 'retry: 60000\n\n' + body + (end ? 'event: end\ndata: {}\n\n' : '');
}

export interface MockOptions {
  /** Response for POST /api/resurrections; defaults to 201 with the fixture id. */
  create?: (body: unknown) => { status: number; json: unknown };
}

export async function mockApi(page: Page, f: Fixture, opts: MockOptions = {}) {
  const id = f.snapshot.id;
  const finished = ['COMPLETED', 'FAILED', 'CANCELLED'].includes(String(f.snapshot.status));
  const posts: unknown[] = [];
  const cancels: string[] = [];

  await page.route('**/api/github/status', (r) =>
    r.fulfill({ json: { configured: false, connected: false } }),
  );
  await page.route('**/api/resurrections', async (r: Route) => {
    if (r.request().method() === 'POST') {
      const body = r.request().postDataJSON() as unknown;
      posts.push(body);
      const res = opts.create?.(body) ?? { status: 201, json: { id } };
      return r.fulfill({ status: res.status, json: res.json });
    }
    return r.fulfill({
      json: {
        jobs: [
          {
            id,
            owner: f.snapshot.owner,
            name: f.snapshot.name,
            status: f.snapshot.status,
            health: f.snapshot.health,
            heartbeat: f.snapshot.heartbeat,
            createdAt: f.snapshot.createdAt,
            finishedAt: f.snapshot.finishedAt,
          },
        ],
      },
    });
  });
  await page.route(`**/api/resurrections/${id}`, (r) => r.fulfill({ json: f.snapshot }));
  await page.route(`**/api/resurrections/${id}/events*`, (r) => {
    const after = Number(r.request().headers()['last-event-id'] ?? 0) || 0;
    return r.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' },
      body: sse(f.events, after, finished),
    });
  });
  await page.route(`**/api/resurrections/${id}/cancel`, (r) => {
    cancels.push(id);
    return r.fulfill({ json: { ok: true } });
  });
  await page.route(`**/api/resurrections/${id}/report*`, (r) => {
    const json = new URL(r.request().url()).searchParams.get('format') === 'json';
    const base = `${f.snapshot.owner}-${f.snapshot.name}-resurrection-report`;
    return r.fulfill({
      body: json ? f.reportJson : f.reportMd,
      headers: {
        'content-type': json ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8',
        'content-disposition': `attachment; filename="${base}.${json ? 'json' : 'md'}"`,
      },
    });
  });
  await page.route(`**/api/resurrections/${id}/patch`, (r) =>
    f.patch
      ? r.fulfill({
          body: f.patch,
          headers: {
            'content-type': 'text/x-patch; charset=utf-8',
            'content-disposition': `attachment; filename="${f.snapshot.owner}-${f.snapshot.name}-revived.patch"`,
          },
        })
      : r.fulfill({ status: 404, json: { error: { code: 'NO_PATCH', message: 'No verified changes.' } } }),
  );
  return { posts, cancels };
}
