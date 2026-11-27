'use client';

import { motion } from 'framer-motion';
import type { JobIntelView } from '@/lib/types';
import { SEVERITY_META } from './FindingsPanel';

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="min-w-0 rounded-md border border-moss bg-crypt/60 px-3 py-2.5" title={hint}>
      <dt className="eyebrow truncate">{label}</dt>
      <dd className="mt-1 truncate font-mono text-lg tabular-nums text-bone">{value}</dd>
    </div>
  );
}

/** Live repository intelligence: inventory, coverage, architecture and severity breakdown. */
export function IntelPanel({ intel }: { intel: JobIntelView }) {
  const s = intel.summary;
  const c = intel.coverage;
  if (!s || !c) {
    return (
      <section className="panel mt-6 p-4 sm:p-5" aria-label="Repository analysis">
        <p className="text-sm text-ash">Repository analysis has not produced results yet.</p>
      </section>
    );
  }
  const a = intel.architecture;
  const sev = s.severity;
  const totalFindings = Object.values(sev).reduce((x, y) => x + y, 0);

  return (
    <motion.section
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35 }}
      className="panel mt-6 p-4 sm:p-5"
      aria-labelledby="intel-title"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Repository intelligence</p>
          <h2 id="intel-title" className="mt-1 font-display text-2xl text-bone">
            What is buried here
          </h2>
        </div>
        <p className="font-mono text-xs text-dust">
          analysed in {(c.durationMs / 1000).toFixed(1)}s · nothing executed on the host
        </p>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Files seen" value={c.filesSeen.toLocaleString()} />
        <Stat
          label="Source analysed"
          value={`${c.sourceFilesAnalyzed.toLocaleString()} / ${c.sourceFiles.toLocaleString()}`}
          hint="Source and test files that were read and scanned"
        />
        <Stat label="Coverage" value={`${c.percent}%`} hint="Analysed source files / source files seen" />
        <Stat label="Packages" value={s.packages} />
        <Stat label="Internal imports" value={a ? a.edges.toLocaleString() : 'n/a'} />
        <Stat label="Findings" value={totalFindings} />
      </dl>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <div>
          <h3 className="eyebrow">Languages</h3>
          <ul className="mt-2 space-y-1.5">
            {s.languages.slice(0, 8).map((l) => {
              const max = s.languages[0]?.files || 1;
              return (
                <li key={l.language} className="text-xs">
                  <div className="flex justify-between font-mono text-ash">
                    <span>{l.language}</span>
                    <span className="tabular-nums text-dust">{l.files}</span>
                  </div>
                  <div className="mt-0.5 h-1 rounded-full bg-moss">
                    <div
                      className="h-1 rounded-full bg-pulse/70"
                      style={{ width: `${Math.max(4, (l.files / max) * 100)}%` }}
                    />
                  </div>
                </li>
              );
            })}
            {s.languages.length === 0 && <li className="text-xs text-dust">No source files detected.</li>}
          </ul>
        </div>

        <div>
          <h3 className="eyebrow">Stack</h3>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {[...s.packageManagers, ...s.monorepoTools, ...s.frameworks].map((e) => (
              <span
                key={e.name}
                title={e.evidence}
                className="rounded-sm border border-lichen px-2 py-0.5 font-mono text-[11px] text-ash"
              >
                {e.name}
              </span>
            ))}
          </div>
          {c.notExecuted.length > 0 && (
            <p className="mt-3 text-xs text-candle">
              Detected but not executed (no install/build/test adapter): {c.notExecuted.join(', ')}
            </p>
          )}
          {c.unsupportedLanguages.length > 0 && (
            <p className="mt-2 text-xs text-dust">
              Inventoried only, no import or rule analysis: {c.unsupportedLanguages.join(', ')}
            </p>
          )}
        </div>

        <div>
          <h3 className="eyebrow">Severity</h3>
          <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Findings by severity">
            {(['critical', 'high', 'medium', 'low', 'info'] as const).map((k) => (
              <li
                key={k}
                className={`rounded-sm px-2 py-0.5 font-mono text-[11px] ring-1 ${SEVERITY_META[k].className}`}
              >
                {k} {sev[k]}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-ash">
            Vulnerability check:{' '}
            <span className={c.vulnerabilityCheck === 'checked' ? 'text-pulse' : 'text-candle'}>
              {c.vulnerabilityCheck}
            </span>
            {c.vulnerabilityCheck === 'failed' &&
              ' (the database could not be reached; dependencies were not checked)'}
          </p>
          {c.notAnalyzed.length > 0 && (
            <ul className="mt-2 space-y-0.5 text-xs text-dust">
              {c.notAnalyzed.map((n) => (
                <li key={n.reason}>
                  Not analysed: {n.count} file(s), {n.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {a && (
        <details className="mt-4 rounded-md border border-moss bg-crypt/40 p-3">
          <summary className="cursor-pointer font-display text-base text-bone focus-visible:outline-2">
            Architecture map · {a.modules.length} modules · {a.cycles.length} cycles · {a.routes.length}{' '}
            routes · {a.models.length} models
          </summary>
          <div className="mt-3 grid gap-4 text-xs lg:grid-cols-2">
            <div>
              <h4 className="eyebrow">Modules</h4>
              <ul className="mt-1.5 max-h-64 space-y-1 overflow-y-auto pr-2">
                {a.modules.map((m) => (
                  <li key={m.name} className="font-mono text-ash">
                    <span className="text-bone">{m.name}</span>{' '}
                    <span className="text-dust">
                      ({m.files} files, {m.role})
                    </span>
                    {m.dependsOn.length > 0 && (
                      <span className="block pl-3 text-dust">→ {m.dependsOn.slice(0, 6).join(', ')}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
            <div className="space-y-3">
              {a.entryPoints.length > 0 && (
                <div>
                  <h4 className="eyebrow">Entry points</h4>
                  <p className="mt-1 break-words font-mono text-ash">
                    {a.entryPoints.slice(0, 12).join(', ')}
                  </p>
                </div>
              )}
              {a.routes.length > 0 && (
                <div>
                  <h4 className="eyebrow">HTTP routes</h4>
                  <ul className="mt-1 max-h-40 overflow-y-auto font-mono text-ash">
                    {a.routes.slice(0, 60).map((r, i) => (
                      <li key={`${r.file}:${r.line}:${i}`}>
                        <span className="text-pulse/80">{r.method}</span> {r.path}{' '}
                        <span className="text-dust">{r.file}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {a.models.length > 0 && (
                <div>
                  <h4 className="eyebrow">Data models</h4>
                  <p className="mt-1 font-mono text-ash">
                    {a.models
                      .slice(0, 30)
                      .map((m) => `${m.name} (${m.orm})`)
                      .join(', ')}
                  </p>
                </div>
              )}
              {a.cycles.length > 0 && (
                <div>
                  <h4 className="eyebrow">Circular imports</h4>
                  <ul className="mt-1 font-mono text-candle">
                    {a.cycles.slice(0, 5).map((cy) => (
                      <li key={cy.join('|')} className="break-words">
                        {cy.join(' ↔ ')}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {a.authFiles.length > 0 && (
                <div>
                  <h4 className="eyebrow">Authentication-related files (never auto-edited)</h4>
                  <p className="mt-1 break-words font-mono text-ash">{a.authFiles.slice(0, 15).join(', ')}</p>
                </div>
              )}
            </div>
          </div>
        </details>
      )}
    </motion.section>
  );
}
