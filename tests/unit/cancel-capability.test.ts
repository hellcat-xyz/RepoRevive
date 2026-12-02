import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkJobCapability,
  hashJobCapability,
  jobCapabilityCookieName,
  newJobCapability,
} from '@/server/job-capability';

/**
 * Regression: anyone could cancel any anonymous job by id, and anonymous job ids are listed publicly
 * (GET /api/resurrections). Cancelling now needs the capability cookie handed to the creating browser.
 */
const JOB_ID = 'cjld2cjxh0000qzrmn831i7rn';
const db = vi.hoisted(() => ({
  job: null as null | { status: string; ownerId: string | null; cancelTokenHash: string | null },
  updates: 0,
}));
vi.mock('@/server/db', () => ({
  prisma: {
    resurrection: {
      findUnique: async () => db.job,
      updateMany: async () => {
        db.updates++;
        return { count: 1 };
      },
      update: async () => {
        db.updates++;
        return {};
      },
    },
  },
}));

const { POST } = await import('@/app/api/resurrections/[id]/cancel/route');

function cancel(cookie?: string) {
  const req = new NextRequest(`http://localhost:3000/api/resurrections/${JOB_ID}/cancel`, {
    method: 'POST',
    headers: cookie ? { cookie } : {},
  });
  return POST(req, { params: Promise.resolve({ id: JOB_ID }) });
}

describe('job capability', () => {
  it('accepts only the exact token and stores only its hash', () => {
    const { token, hash } = newJobCapability();
    expect(hash).toBe(hashJobCapability(token));
    expect(hash).not.toContain(token);
    expect(checkJobCapability(hash, token)).toBe(true);
    expect(checkJobCapability(hash, token + 'x')).toBe(false);
    expect(checkJobCapability(hash, undefined)).toBe(false);
    expect(checkJobCapability(null, token)).toBe(false);
    expect(checkJobCapability(hash, 'a'.repeat(1000))).toBe(false);
  });
});

describe('POST /api/resurrections/:id/cancel (anonymous jobs)', () => {
  beforeEach(() => {
    db.updates = 0;
  });

  it('refuses a caller that only knows the job id', async () => {
    const { hash } = newJobCapability();
    db.job = { status: 'BASELINE', ownerId: null, cancelTokenHash: hash };
    const res = await cancel();
    expect(res.status).toBe(403);
    expect(db.updates).toBe(0);
  });

  it('refuses a forged capability cookie', async () => {
    const { hash } = newJobCapability();
    db.job = { status: 'BASELINE', ownerId: null, cancelTokenHash: hash };
    const res = await cancel(`${jobCapabilityCookieName(JOB_ID)}=${newJobCapability().token}`);
    expect(res.status).toBe(403);
    expect(db.updates).toBe(0);
  });

  it('refuses historic anonymous jobs that have no capability', async () => {
    db.job = { status: 'QUEUED', ownerId: null, cancelTokenHash: null };
    expect((await cancel()).status).toBe(403);
    expect(db.updates).toBe(0);
  });

  it('lets the creating browser cancel', async () => {
    const { token, hash } = newJobCapability();
    db.job = { status: 'BASELINE', ownerId: null, cancelTokenHash: hash };
    const res = await cancel(`${jobCapabilityCookieName(JOB_ID)}=${token}`);
    expect(res.status).toBe(200);
    expect(db.updates).toBeGreaterThan(0);
  });
});
