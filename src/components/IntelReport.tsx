'use client';

import type { ResurrectionReport } from '@/lib/types';
import { SEVERITY_META } from './FindingsPanel';

/** Final-report section for repository intelligence: what was fixed, what remains, security, budgets. */
export function IntelReport({ report }: { report: ResurrectionReport }) {
  const intel = report.intel;
  if (!intel) return null;
  const fixed = intel.findings.filter((f) => f.status === 'fixed');
  const remaining = intel.findings.filter((f) => f.status !== 'fixed' && f.severity !== 'info');
  const security = remaining.filter(
    (f) => f.category === 'security' || f.category === 'secret' || f.category === 'dependency',
  );
  const u = intel.llmUsage;
  return (
    <section className="panel mt-6 p-4 sm:p-5" aria-labelledby="intel-report-title">
      <p className="eyebrow">Final report</p>
      <h2 id="intel-report-title" className="mt-1 font-display text-2xl text-bone">
        Findings after the resurrection
      </h2>
      <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          ['Findings', intel.findings.length],
          ['Fixed by kept changes', fixed.length],
          ['Remaining', remaining.length],
          ['Security / dependency open', security.length],
        ].map(([k, v]) => (
          <div key={k} className="rounded-md border border-moss bg-crypt/60 px-3 py-2.5">
            <dt className="eyebrow">{k}</dt>
            <dd className="mt-1 font-mono text-lg tabular-nums text-bone">{v}</dd>
          </div>
        ))}
      </dl>
      {security.length > 0 && (
        <div className="mt-4">
          <h3 className="eyebrow">Security findings for review</h3>
          <ul className="mt-2 space-y-1">
            {security.slice(0, 25).map((f) => (
              <li key={f.fingerprint} className="text-sm text-ash">
                <span
                  className={`mr-2 rounded-sm px-1.5 font-mono text-[10px] uppercase ring-1 ${SEVERITY_META[f.severity].className}`}
                >
                  {f.severity}
                </span>
                {f.title} <span className="text-dust">({f.confidence} confidence)</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="mt-4 grid gap-3 text-xs text-ash sm:grid-cols-2">
        <p>
          Options: deep analysis {intel.options.deepAnalysis ? 'on' : 'off'}, automatic repair{' '}
          {intel.options.autoRepair ? 'on' : 'off'}. Coverage {intel.coverage.percent}% of source files;
          vulnerability check {intel.coverage.vulnerabilityCheck}.
        </p>
        <p>
          {u
            ? `AI usage: ${u.requests} request(s), ${u.promptTokens + u.completionTokens} tokens.`
            : 'No AI model was configured; all repairs came from deterministic strategies.'}
        </p>
      </div>
      {intel.limitsReached.length > 0 && (
        <ul className="mt-3 space-y-0.5 text-xs text-candle">
          {intel.limitsReached.map((l) => (
            <li key={l}>Limit reached: {l}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
