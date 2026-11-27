import { z } from 'zod';
import type { Advisory, VulnerabilityDatabase, VulnQuery } from '../core/ports';
import { normalizePyName } from './lockfiles';

const BASE = 'https://api.osv.dev/v1';
const BATCH = 500;
const MAX_DETAILS = 150;
const NAME_RE = /^[A-Za-z0-9@][A-Za-z0-9@/._:+-]{0,213}$/;
const VERSION_RE = /^[0-9][0-9A-Za-z.+_-]{0,63}$/;

const BatchSchema = z.object({
  results: z.array(z.object({ vulns: z.array(z.object({ id: z.string().max(100) })).optional() })),
});

const VulnSchema = z.object({
  id: z.string().max(100),
  aliases: z.array(z.string().max(100)).optional(),
  summary: z.string().max(2000).optional(),
  details: z.string().optional(),
  database_specific: z.object({ severity: z.string().optional() }).passthrough().optional(),
  severity: z.array(z.object({ type: z.string(), score: z.string() })).optional(),
  affected: z
    .array(
      z.object({
        package: z.object({ name: z.string(), ecosystem: z.string() }).optional(),
        ranges: z
          .array(z.object({ type: z.string(), events: z.array(z.record(z.string(), z.string())) }))
          .optional(),
        database_specific: z.object({ severity: z.string().optional() }).passthrough().optional(),
      }),
    )
    .optional(),
});

type OsvVuln = z.infer<typeof VulnSchema>;

function mapSeverity(v: OsvVuln): Advisory['severity'] {
  const s = (
    v.database_specific?.severity ??
    v.affected?.find((a) => a.database_specific?.severity)?.database_specific?.severity ??
    ''
  ).toUpperCase();
  if (s === 'CRITICAL') return 'critical';
  if (s === 'HIGH') return 'high';
  if (s === 'MODERATE' || s === 'MEDIUM') return 'medium';
  if (s === 'LOW') return 'low';
  // CVSS v3 vector: derive a coarse rating from the impact metrics only when no rating is given.
  const vec = v.severity?.find((x) => x.type.startsWith('CVSS_V3'))?.score ?? '';
  if (/C:H\/I:H|I:H\/A:H/.test(vec)) return 'high';
  if (/[CIA]:[HL]/.test(vec)) return 'medium';
  return 'unknown';
}

function samePackage(ecosystem: string, a: string, b: string): boolean {
  if (ecosystem === 'PyPI') return normalizePyName(a) === normalizePyName(b);
  return a === b;
}

export function toAdvisory(v: OsvVuln, q: VulnQuery): Advisory {
  const fixed = new Set<string>();
  for (const a of v.affected ?? []) {
    if (
      !a.package ||
      a.package.ecosystem !== q.ecosystem ||
      !samePackage(q.ecosystem, a.package.name, q.name)
    )
      continue;
    for (const r of a.ranges ?? [])
      for (const e of r.events)
        if (e.fixed && VERSION_RE.test(e.fixed.replace(/^v/, ''))) fixed.add(e.fixed.replace(/^v/, ''));
  }
  return {
    id: v.id,
    aliases: (v.aliases ?? []).slice(0, 10),
    summary: (v.summary ?? v.details ?? '').split('\n')[0]!.slice(0, 300),
    severity: mapSeverity(v),
    fixed: [...fixed],
    url: `https://osv.dev/vulnerability/${encodeURIComponent(v.id)}`,
  };
}

/** OSV client. Sends only {ecosystem, name, version}; responses are schema-validated and bounded. */
export class OsvVulnerabilityDatabase implements VulnerabilityDatabase {
  constructor(private readonly opts: { timeoutMs?: number; fetchImpl?: typeof fetch } = {}) {}

  private get fetch(): typeof fetch {
    return this.opts.fetchImpl ?? fetch;
  }

  async query(queries: VulnQuery[]): Promise<Advisory[][]> {
    const valid = queries.map(
      (q) =>
        NAME_RE.test(q.name) &&
        VERSION_RE.test(q.version) &&
        /^(?:npm|PyPI|crates\.io|Go|Maven)$/.test(q.ecosystem),
    );
    const ids: string[][] = queries.map(() => []);
    for (let start = 0; start < queries.length; start += BATCH) {
      const slice = queries.slice(start, start + BATCH);
      const sendIdx = slice.map((_, i) => start + i).filter((i) => valid[i]);
      if (sendIdx.length === 0) continue;
      const res = await this.fetch(`${BASE}/querybatch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'RepoRevive' },
        body: JSON.stringify({
          queries: sendIdx.map((i) => ({
            package: { name: queries[i]!.name, ecosystem: queries[i]!.ecosystem },
            version: queries[i]!.version,
          })),
        }),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 20_000),
        redirect: 'error',
      });
      if (!res.ok) throw new Error(`OSV querybatch returned HTTP ${res.status}`);
      const body = BatchSchema.parse(await res.json());
      body.results.forEach((r, k) => {
        const i = sendIdx[k];
        if (i !== undefined) ids[i] = (r.vulns ?? []).map((v) => v.id).slice(0, 50);
      });
    }

    const unique = [...new Set(ids.flat())].slice(0, MAX_DETAILS);
    const details = new Map<string, OsvVuln>();
    for (let i = 0; i < unique.length; i += 6) {
      const chunk = unique.slice(i, i + 6);
      const got = await Promise.all(
        chunk.map(async (id) => {
          const r = await this.fetch(`${BASE}/vulns/${encodeURIComponent(id)}`, {
            headers: { 'user-agent': 'RepoRevive' },
            signal: AbortSignal.timeout(this.opts.timeoutMs ?? 20_000),
            redirect: 'error',
          });
          if (!r.ok) throw new Error(`OSV vulns/${id} returned HTTP ${r.status}`);
          return VulnSchema.parse(await r.json());
        }),
      );
      for (const v of got) details.set(v.id, v);
    }
    return queries.map((q, i) =>
      ids[i]!.map((id) => {
        const v = details.get(id);
        if (v) return toAdvisory(v, q);
        // Over the detail limit: keep the advisory, but with no fix information it is never auto-repaired.
        return {
          id,
          aliases: [],
          summary: 'Details not fetched (per-job advisory limit reached).',
          severity: 'unknown' as const,
          fixed: [],
          url: `https://osv.dev/vulnerability/${encodeURIComponent(id)}`,
        };
      }),
    );
  }
}
