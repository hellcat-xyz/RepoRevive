'use client';

import type { CheckStatus } from '@/engine/core/types';
import type { ProjectExtraVerification } from '@/engine/extra-verification';

/** Distinct styles so a skipped, blocked or unverified check never looks like a pass. */
const TONE: Record<CheckStatus, string> = {
  passed: 'bg-ecto-400/10 text-ecto-300 ring-ecto-400/30',
  failed: 'bg-rose-400/10 text-rose-300 ring-rose-400/30',
  timeout: 'bg-amber-400/10 text-amber-300 ring-amber-400/30',
  blocked: 'bg-rose-400/[0.04] text-rose-200/70 ring-rose-400/20',
  skipped: 'bg-white/[0.03] text-zinc-500 ring-white/10',
  'not-applicable': 'bg-white/[0.03] text-zinc-500 ring-white/10',
  'not-verified': 'bg-spirit-400/10 text-spirit-200 ring-spirit-400/30',
};

function Pill({ status }: { status: CheckStatus | null }) {
  if (!status) return <span className="text-zinc-600">—</span>;
  return (
    <span
      className={`inline-flex rounded-full px-2.5 py-0.5 font-mono text-[11px] uppercase tracking-wider ring-1 ${TONE[status]}`}
    >
      {status === 'not-applicable' ? 'n/a' : status}
    </span>
  );
}

/** Additional checks (type check, lint, vet) and the runtime probe. Reported only; they never decide a fix. */
export function ExtraChecksPanel({ results }: { results: ProjectExtraVerification[] }) {
  const multi = results.length > 1 || results.some((r) => r.project);
  const probes = results.filter((r) => r.runtimeProbe);
  return (
    <div className="space-y-5">
      {results.some((r) => r.checks.length > 0) && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Additional checks, baseline and final</caption>
            <thead>
              <tr className="text-left text-xs text-zinc-500">
                {multi && <th className="pb-2 font-normal">Project</th>}
                <th className="pb-2 font-normal">Check</th>
                <th className="pb-2 font-normal">Baseline</th>
                <th className="pb-2 font-normal">Final</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {results.flatMap((r) =>
                r.checks.map((c) => (
                  <tr key={`${r.project}:${c.id}`}>
                    {multi && (
                      <td className="py-2.5 font-mono text-xs text-zinc-400">{r.project || '(root)'}</td>
                    )}
                    <td className="py-2.5 text-zinc-300" title={c.command}>
                      {c.label}
                    </td>
                    <td className="py-2.5">
                      <Pill status={c.baseline} />
                    </td>
                    <td className="py-2.5">
                      <Pill status={c.final} />
                      {c.regression && (
                        <span className="ml-2 font-mono text-[11px] uppercase text-rose-300">regression</span>
                      )}
                      {c.improved && (
                        <span className="ml-2 font-mono text-[11px] uppercase text-ecto-300">improved</span>
                      )}
                    </td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      )}
      {probes.map((r) => {
        const p = r.runtimeProbe!;
        return (
          <div
            key={`probe:${r.project}`}
            className="rounded-lg border border-white/[0.06] bg-crypt-950/50 p-3"
          >
            <p className="flex flex-wrap items-center gap-2 text-sm text-zinc-200">
              Runtime probe{multi ? ` · ${r.project || '(root)'}` : ''} <Pill status={p.status} />
            </p>
            <p className="mt-1 text-sm text-zinc-400">{p.detail}</p>
            {p.endpoints.length > 0 && (
              <ul className="mt-2 space-y-0.5 font-mono text-xs text-zinc-400">
                {p.endpoints.map((e) => (
                  <li key={e.path}>
                    GET {e.path} →{' '}
                    <span className={e.status !== null && e.status < 500 ? 'text-ecto-300' : 'text-rose-300'}>
                      {e.status ?? 'no response'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
      <p className="text-xs text-zinc-500">
        These checks are reported only and did not decide whether a fix was kept. A skipped, blocked or
        unverified check is not a pass.
      </p>
    </div>
  );
}
