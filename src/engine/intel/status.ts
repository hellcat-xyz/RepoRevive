import type { AttemptRecord } from '../core/types';
import { classify } from './inventory';
import { scanDockerfile, scanSource } from './rules';
import { scanSecrets } from './secrets';
import type { Finding } from './types';

const OSV_TO_ID: Record<string, string> = {
  npm: 'npm',
  PyPI: 'PyPI',
  'crates.io': 'crates.io',
  Go: 'Go',
  Maven: 'Maven',
};

/**
 * Status of each finding after the repair stage. A finding is `fixed` only when a kept change touched it
 * and a re-scan of the final content no longer reports it; everything else stays `open`.
 * `finalContent` maps repository paths changed by kept fixes to their final content (null = deleted).
 */
export function finalFindingStatus(
  findings: Finding[],
  attempts: AttemptRecord[],
  finalContent: Map<string, string | null>,
  now: Date,
): Finding[] {
  const kept = attempts.filter((a) => a.status === 'VERIFIED' || a.status === 'VERIFIED_STATIC');
  const rescans = new Map<string, Finding[]>();
  const rescan = (path: string, content: string): Finding[] => {
    if (!rescans.has(path)) {
      const c = classify(path);
      const out = [...scanSecrets(path, content)];
      if ((c.cls === 'source' || c.cls === 'test') && c.language)
        out.push(...scanSource(path, c.language, content, c.cls === 'test'));
      if (c.cls === 'docker') out.push(...scanDockerfile(path, content, now));
      rescans.set(path, out);
    }
    return rescans.get(path)!;
  };
  return findings.map((f) => {
    // Findings tracked by a repair-loop issue are fixed exactly when a kept attempt targeted that issue.
    if (f.issueFingerprint && kept.some((a) => a.fingerprint === f.issueFingerprint))
      return { ...f, status: 'fixed' as const };
    if (f.rule === 'dependency/vulnerable' && f.package) {
      const fp = `vulnerable-dependency:${OSV_TO_ID[f.ecosystem ?? ''] ?? f.ecosystem}:${f.package}`;
      const fixed = kept.some((a) => a.fingerprint === fp && (a.project ?? '') === (f.project ?? ''));
      return fixed ? { ...f, status: 'fixed' as const } : f;
    }
    if (!f.file || !finalContent.has(f.file) || f.category === 'architecture') return f;
    const content = finalContent.get(f.file);
    if (content === null || content === undefined) return { ...f, status: 'fixed' as const };
    const still = rescan(f.file, content).some((n) => n.rule === f.rule && n.evidence === f.evidence);
    return still ? f : { ...f, status: 'fixed' as const };
  });
}
