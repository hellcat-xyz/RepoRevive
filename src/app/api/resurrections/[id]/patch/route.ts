import type { NextRequest } from 'next/server';
import { jsonError, validJobId } from '@/server/api';
import { canView, currentUser } from '@/server/auth';
import { prisma } from '@/server/db';
import { patchDownload } from '@/server/downloads';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!validJobId(id)) return jsonError(400, 'INVALID_ID', 'Invalid resurrection id.');
  const job = await prisma.resurrection.findUnique({
    where: { id },
    select: { owner: true, name: true, patch: true, commitSha: true, ownerId: true },
  });
  if (!job || !canView(job, await currentUser(req)))
    return jsonError(404, 'NOT_FOUND', 'No such resurrection.');
  const download = patchDownload(job);
  if (!download) return jsonError(404, 'NO_PATCH', 'This resurrection produced no verified changes.');
  return new Response(download.body, {
    headers: {
      'content-type': download.contentType,
      'content-disposition': `attachment; filename="${download.filename}"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}
