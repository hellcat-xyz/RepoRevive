import type { PrismaClient } from '@prisma/client';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Health } from '@/engine/core/types';
import type { GithubAppConfig } from '@/server/config';
import { processPublications } from '@/server/publication-worker';
import {
  appendJobEvent,
  applyPublicationAction,
  publicationGate,
  type PublishEvidence,
} from '@/server/publications';

/**
 * Regression: a publication BLOCKED by the publish policy (failed or partial verification) could be retried into
 * QUEUED and was then pushed to GitHub without the policy being evaluated again.
 */
const passedSteps = {
  install: { status: 'passed' },
  build: { status: 'passed' },
  test: { status: 'passed' },
};
const failedSteps = {
  install: { status: 'passed' },
  build: { status: 'passed' },
  test: { status: 'failed' },
};

const evidence = (over: Partial<PublishEvidence> = {}): PublishEvidence => ({
  ownerId: 'u1',
  publishMode: 'REVIEW_PR',
  allowPartialPublish: false,
  health: 'REVIVED',
  report: { verification: { final: { steps: passedSteps } } },
  ...over,
});
const changes = [{ path: '.npmrc', before: null, after: 'legacy-peer-deps=true\n' }];
const partial = evidence({
  health: 'PARTIALLY_REVIVED',
  report: { verification: { final: { steps: failedSteps } } },
});

describe('publicationGate', () => {
  it('allows a verified REVIVED result and denies partial, failed or evidence-free results', () => {
    expect(publicationGate(evidence(), { changes, baseSha: 'a'.repeat(40) }).allowed).toBe(true);
    expect(publicationGate(partial, { changes, baseSha: 'a'.repeat(40) }).allowed).toBe(false);
    expect(
      publicationGate(evidence({ health: 'UNRECOVERABLE' }), { changes, baseSha: 'a'.repeat(40) }).allowed,
    ).toBe(false);
    expect(publicationGate(evidence({ report: null }), { changes, baseSha: 'a'.repeat(40) }).allowed).toBe(
      false,
    );
    expect(publicationGate(evidence(), { changes: [], baseSha: 'a'.repeat(40) }).allowed).toBe(false);
    expect(publicationGate(evidence(), { changes, baseSha: '' }).allowed).toBe(false);
    expect(
      publicationGate(evidence({ publishMode: 'PATCH_ONLY' }), { changes, baseSha: 'a'.repeat(40) }).allowed,
    ).toBe(false);
    expect(publicationGate(evidence({ ownerId: null }), { changes, baseSha: 'a'.repeat(40) }).allowed).toBe(
      false,
    );
  });

  it('P: a result that is not REVIVED (or opted-in PARTIALLY_REVIVED) is never publishable', () => {
    const health = fc.constantFrom<Health>(
      'DEAD',
      'DIAGNOSING',
      'REPAIRING',
      'PARTIALLY_REVIVED',
      'REVIVED',
      'UNRECOVERABLE',
    );
    const status = fc.constantFrom('passed', 'failed', 'timeout', 'skipped');
    fc.assert(
      fc.property(
        health,
        fc.boolean(),
        fc.record({ install: status, build: status, test: status }),
        (h, allowPartial, s) => {
          const report = {
            verification: {
              final: {
                steps: {
                  install: { status: s.install },
                  build: { status: s.build },
                  test: { status: s.test },
                },
              },
            },
          };
          const d = publicationGate(evidence({ health: h, allowPartialPublish: allowPartial, report }), {
            changes,
            baseSha: 'b'.repeat(40),
          });
          if (d.allowed) {
            expect(h === 'REVIVED' || (h === 'PARTIALLY_REVIVED' && allowPartial)).toBe(true);
            expect(s.install).toBe('passed');
          }
        },
      ),
    );
  });
});

function fakeDb(pub: { status: string }, job: PublishEvidence) {
  const state = {
    id: 'p1',
    resurrectionId: 'j',
    attempts: 0,
    allowFork: false,
    changes,
    baseSha: 'c'.repeat(40),
    lastError: null as string | null,
    lastErrorCode: null as string | null,
    ...pub,
  };
  const githubCalls: string[] = [];
  const db = {
    publication: {
      findUnique: async () => state,
      findMany: async () =>
        state.status === 'QUEUED'
          ? [{ ...state, resurrection: { ...job, ownerUser: { login: 'octo' } } }]
          : [],
      updateMany: async ({ where, data }: { where: { status: string }; data: Record<string, unknown> }) => {
        if (state.status !== where.status) return { count: 0 };
        Object.assign(state, data);
        return { count: 1 };
      },
      update: async ({ data }: { data: Record<string, unknown> }) => Object.assign(state, data),
    },
    resurrection: { findUnique: async () => job },
    githubConnection: {
      findUnique: async () => {
        githubCalls.push('token');
        return null;
      },
    },
    $executeRaw: async () => 1,
  };
  return { db: db as unknown as PrismaClient, state, githubCalls };
}

const cfg = { baseUrl: 'http://localhost:3000' } as GithubAppConfig;

describe('publication retry cannot bypass the publish policy', () => {
  it('retrying a policy-BLOCKED partial result is refused and the row stays BLOCKED', async () => {
    const f = fakeDb({ status: 'BLOCKED' }, partial);
    const r = await applyPublicationAction(f.db, 'j', 'retry', { connectionActive: true });
    expect(r).toMatchObject({ ok: false, error: { code: 'POLICY' } });
    expect(f.state.status).toBe('BLOCKED');
  });

  it('approving a failed result is refused', async () => {
    const f = fakeDb({ status: 'PENDING_APPROVAL' }, evidence({ health: 'UNRECOVERABLE' }));
    expect(await applyPublicationAction(f.db, 'j', 'approve', { connectionActive: true })).toMatchObject({
      ok: false,
      error: { code: 'POLICY' },
    });
    expect(f.state.status).toBe('PENDING_APPROVAL');
  });

  it('the worker re-checks the policy and blocks a queued partial result before touching GitHub', async () => {
    const f = fakeDb({ status: 'QUEUED' }, partial);
    await processPublications(f.db, cfg, 'w1');
    expect(f.state).toMatchObject({ status: 'BLOCKED', lastErrorCode: 'POLICY' });
    expect(f.githubCalls).toEqual([]);
  });

  it('a queued REVIVED result passes the gate and proceeds to credentials', async () => {
    const f = fakeDb({ status: 'QUEUED' }, evidence());
    await processPublications(f.db, cfg, 'w1');
    expect(f.githubCalls).toEqual(['token']);
    expect(f.state.lastErrorCode).toBe('AUTH_EXPIRED');
  });
});

describe('publication events are redacted', () => {
  it('a GitHub error message carrying a token is redacted before it is stored', async () => {
    const stored: unknown[] = [];
    const db = {
      $executeRaw: async (_s: TemplateStringsArray, ...values: unknown[]) => {
        stored.push(...values);
        return 1;
      },
    } as unknown as PrismaClient;
    const token = 'ghp_' + 'Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0Pp9Oo8';
    await appendJobEvent(db, 'j', { level: 'error', message: `GitHub said: bad credentials ${token}` });
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(JSON.stringify(stored)).toContain('GitHub said');
  });
});
