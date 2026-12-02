import { reportToMarkdown, type ResurrectionReport } from '@/engine/report';

/**
 * Pure builders for the downloadable artifacts (.patch, .json, .md). The API routes only add auth and
 * headers, so tests exercise the exact bytes a user downloads.
 */

export interface Download {
  filename: string;
  contentType: string;
  body: string;
}

function safeName(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]/g, '_');
}

/**
 * The stored patch with a short preamble. `git apply` ignores text before the first `diff --git` line,
 * so the downloaded file applies as-is. Returns null when there is nothing to download.
 */
export function patchDownload(job: {
  owner: string;
  name: string;
  commitSha: string | null;
  patch: string | null;
}): Download | null {
  if (!job.patch || !job.patch.startsWith('diff --git ')) return null;
  const filename = safeName(`${job.owner}-${job.name}-revived.patch`);
  const sha = job.commitSha && /^[0-9a-f]{40}$/.test(job.commitSha) ? ` @ ${job.commitSha}` : '';
  const header =
    `RepoRevive verified patch for ${safeName(job.owner)}/${safeName(job.name)}${sha}\n` +
    `Contains only fixes that were kept after verification.\n` +
    `Apply with: git apply ${filename}\n\n`;
  return { filename, contentType: 'text/x-patch; charset=utf-8', body: header + job.patch };
}

export type ReportFormat = 'json' | 'md';

export function parseReportFormat(value: string | null): ReportFormat | null {
  if (value === null || value === 'md') return 'md';
  if (value === 'json') return 'json';
  return null;
}

export function reportDownload(
  job: { owner: string; name: string; report: unknown },
  format: ReportFormat,
): Download | null {
  if (!job.report || typeof job.report !== 'object') return null;
  const report = job.report as ResurrectionReport;
  const base = safeName(`${job.owner}-${job.name}-resurrection-report`);
  return format === 'json'
    ? {
        filename: `${base}.json`,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(report, null, 2) + '\n',
      }
    : {
        filename: `${base}.md`,
        contentType: 'text/markdown; charset=utf-8',
        body: reportToMarkdown(report),
      };
}
