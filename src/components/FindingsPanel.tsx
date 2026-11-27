'use client';

import { useMemo, useState } from 'react';
import type { Finding } from '@/lib/types';

export const SEVERITY_META: Record<Finding['severity'], { className: string }> = {
  critical: { className: 'bg-rose-500/15 text-rose-300 ring-rose-400/40' },
  high: { className: 'bg-ember/10 text-ember ring-ember/40' },
  medium: { className: 'bg-candle/10 text-candle ring-candle/40' },
  low: { className: 'bg-zinc-500/10 text-zinc-300 ring-zinc-400/30' },
  info: { className: 'bg-white/[0.03] text-dust ring-white/10' },
};

const STATUS_LABEL: Record<Finding['status'], { label: string; className: string }> = {
  open: { label: 'open', className: 'text-ash' },
  fixed: { label: 'fixed (verified change)', className: 'text-pulse' },
  'not-verified': { label: 'not verified', className: 'text-candle' },
};

const CATEGORIES: Finding['category'][] = [
  'security',
  'secret',
  'dependency',
  'bug',
  'configuration',
  'architecture',
];

function FindingCard({ f }: { f: Finding }) {
  const [open, setOpen] = useState(false);
  const st = STATUS_LABEL[f.status];
  return (
    <li className="rounded-md border border-moss bg-crypt/50 p-3">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-start gap-3 text-left focus-visible:outline-2"
      >
        <span
          className={`mt-0.5 shrink-0 rounded-sm px-1.5 py-px font-mono text-[10px] uppercase tracking-wider ring-1 ${SEVERITY_META[f.severity].className}`}
        >
          {f.severity}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm text-bone">{f.title}</span>
          <span className="mt-0.5 block font-mono text-[11px] text-dust">
            {f.category} · confidence {f.confidence} · {f.source}
            {f.file ? ` · ${f.file}${f.line ? `:${f.line}` : ''}` : ''}
          </span>
        </span>
        <span className={`shrink-0 font-mono text-[10px] uppercase tracking-wider ${st.className}`}>
          {st.label}
        </span>
      </button>
      {open && (
        <dl className="mt-3 space-y-2 border-t border-moss pt-3 text-xs">
          <div>
            <dt className="eyebrow">Root cause</dt>
            <dd className="mt-0.5 text-ash">{f.rootCause}</dd>
          </div>
          <div>
            <dt className="eyebrow">Evidence (redacted)</dt>
            <dd className="mt-0.5 whitespace-pre-wrap break-words font-mono text-[11px] text-ash">
              {f.evidence}
            </dd>
          </div>
          {f.reproduction && (
            <div>
              <dt className="eyebrow">Reproduction</dt>
              <dd className="mt-0.5 font-mono text-[11px] text-ash">{f.reproduction}</dd>
            </div>
          )}
          <div>
            <dt className="eyebrow">Suggested repair</dt>
            <dd className="mt-0.5 text-ash">{f.suggestedRepair}</dd>
          </div>
          <div className="text-dust">
            {f.autoRepairSafe
              ? 'RepoRevive may repair this automatically; any change is kept only after verification.'
              : 'Not repaired automatically: needs human review.'}
          </div>
          {f.references && f.references.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {f.references.slice(0, 8).map((id) => (
                <a
                  key={id}
                  href={`https://osv.dev/vulnerability/${encodeURIComponent(id)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-[11px] text-pulse/80 underline-offset-2 hover:underline"
                >
                  {id}
                </a>
              ))}
            </div>
          )}
        </dl>
      )}
    </li>
  );
}

/** Every finding as a card, filterable by category and status. */
export function FindingsPanel({ findings }: { findings: Finding[] }) {
  const [cat, setCat] = useState<Finding['category'] | 'all'>('all');
  const [onlyOpen, setOnlyOpen] = useState(false);
  const shown = useMemo(
    () =>
      findings.filter((f) => (cat === 'all' || f.category === cat) && (!onlyOpen || f.status !== 'fixed')),
    [findings, cat, onlyOpen],
  );
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of findings) m.set(f.category, (m.get(f.category) ?? 0) + 1);
    return m;
  }, [findings]);

  return (
    <section className="panel flex flex-col p-4" aria-labelledby="findings-title">
      <div className="mb-3 flex items-center justify-between">
        <h2 id="findings-title" className="font-display text-lg text-bone">
          Findings
        </h2>
        <span className="font-mono text-xs text-dust">{findings.length}</span>
      </div>
      <div
        className="mb-3 flex flex-wrap items-center gap-1.5"
        role="group"
        aria-label="Filter findings by category"
      >
        {(['all', ...CATEGORIES] as const).map((c) => (
          <button
            key={c}
            type="button"
            aria-pressed={cat === c}
            onClick={() => setCat(c)}
            className={`rounded-sm px-2 py-0.5 font-mono text-[10px] tracking-wider ring-1 transition-colors ${
              cat === c ? 'bg-pulse/15 text-pulse ring-pulse/40' : 'text-ash ring-white/10 hover:text-bone'
            }`}
          >
            {c} {c === 'all' ? findings.length : (counts.get(c) ?? 0)}
          </button>
        ))}
        <label className="ml-auto flex items-center gap-1.5 text-xs text-ash">
          <input
            type="checkbox"
            checked={onlyOpen}
            onChange={(e) => setOnlyOpen(e.target.checked)}
            className="accent-[#6dffa8]"
          />
          open only
        </label>
      </div>
      <ul className="-mr-2 max-h-[520px] flex-1 space-y-2 overflow-y-auto pr-2">
        {shown.length === 0 && <li className="text-sm text-dust">No findings in this view.</li>}
        {shown.slice(0, 300).map((f) => (
          <FindingCard key={f.fingerprint} f={f} />
        ))}
      </ul>
    </section>
  );
}
