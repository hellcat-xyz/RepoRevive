import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { isTerminal } from '@/engine/core/state';
import { jsonError, validJobId } from '@/server/api';
import { canMutate, currentUser, forbiddenOrigin, sameOrigin } from '@/server/auth';
import { prisma } from '@/server/db';
import { checkJobCapability, jobCapabilityCookieName } from '@/server/job-capability';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!validJobId(id)) return jsonError(400, 'INVALID_ID', 'Invalid resurrection id.');
  const job = await prisma.resurrection.findUnique({
    where: { id },
    select: { status: true, ownerId: true, cancelTokenHash: true },
  });
  if (!job) return jsonError(404, 'NOT_FOUND', 'No such resurrection.');
  if (job.ownerId) {
    // Owned jobs: only the signed-in owner may cancel, and cross-site requests are refused.
    if (!sameOrigin(req)) return forbiddenOrigin();
    if (!canMutate(job, await currentUser(req))) return jsonError(404, 'NOT_FOUND', 'No such resurrection.');
  } else if (!checkJobCapability(job.cancelTokenHash, req.cookies.get(jobCapabilityCookieName(id))?.value)) {
    // Anonymous jobs: their ids are public, so only the browser that started the job (it holds the HttpOnly
    // capability cookie) may cancel it. The cookie is SameSite=Strict, which also stops cross-site requests.
    return jsonError(403, 'FORBIDDEN', 'Only the browser that started this resurrection can cancel it.');
  }
  if (isTerminal(job.status)) return NextResponse.json({ ok: true, status: job.status });
  // Not picked up yet: cancel directly (a worker only claims QUEUED jobs without a lock).
  const direct = await prisma.resurrection.updateMany({
    where: { id, status: 'QUEUED', lockedBy: null },
    data: { status: 'CANCELLED', health: 'UNRECOVERABLE', cancelRequested: true, finishedAt: new Date() },
  });
  if (direct.count === 0) {
    // Claimed or running: the worker checks this flag between steps and stops the job.
    await prisma.resurrection.update({ where: { id }, data: { cancelRequested: true } });
  }
  return NextResponse.json({ ok: true });
}
