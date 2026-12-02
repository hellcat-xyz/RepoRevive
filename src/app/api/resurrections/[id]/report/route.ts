import type { NextRequest } from 'next/server';
import { jsonError, validJobId } from '@/server/api';
import { canView, currentUser } from '@/server/auth';
import { prisma } from '@/server/db';
import { parseReportFormat, reportDownload } from '@/server/downloads';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!validJobId(id)) return jsonError(400, 'INVALID_ID', 'Invalid resurrection id.');
  const format = parseReportFormat(new URL(req.url).searchParams.get('format'));
  if (!format) return jsonError(400, 'INVALID_FORMAT', 'format must be "md" or "json".');
  const job = await prisma.resurrection.findUnique({
    where: { id },
    select: { owner: true, name: true, report: true, ownerId: true },
  });
  if (!job || !canView(job, await currentUser(req)))
    return jsonError(404, 'NOT_FOUND', 'No such resurrection.');
  const download = reportDownload(job, format);
  if (!download) return jsonError(409, 'NOT_READY', 'The report is not ready yet.');
  return new Response(download.body, {
    headers: {
      'content-type': download.contentType,
      'content-disposition': `attachment; filename="${download.filename}"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}
