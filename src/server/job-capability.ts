import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Capability for anonymous jobs. Anonymous jobs have no owner, and their ids appear in the public recent-jobs
 * list, so the id alone must not be enough to cancel one. The creating browser receives a random token in an
 * HttpOnly cookie scoped to that job's API path; only its SHA-256 is stored.
 */
export const JOB_CAPABILITY_MAX_AGE = 7 * 24 * 3600;

export function jobCapabilityCookieName(jobId: string): string {
  return `rr_job_${jobId}`;
}

export function newJobCapability(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashJobCapability(token) };
}

export function hashJobCapability(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Constant-time comparison of a presented token against the stored hash. Missing either side denies. */
export function checkJobCapability(storedHash: string | null, presented: string | undefined): boolean {
  if (!storedHash || !presented || presented.length > 128) return false;
  const a = Buffer.from(hashJobCapability(presented), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
