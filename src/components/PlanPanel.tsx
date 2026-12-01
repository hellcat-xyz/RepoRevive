'use client';

import type { AgentRunRecord, RepairPlan } from '@/lib/types';
import { SEVERITY_META } from './FindingsPanel';

const ACTION: Record<RepairPlan['items'][number]['action'], { label: string; className: string }> = {
  'auto-repair': { label: 'automatic', className: 'text-pulse' },
  'ai-assisted': { label: 'AI + test + review', className: 'text-spirit-300' },
  'human-review': { label: 'human review', className: 'text-candle' },
  informational: { label: 'info', className: 'text-dust' },
};

const STATUS: Record<RepairPlan['items'][number]['status'], string> = {
  planned: 'planned',
  repaired: 'repaired',
  attempted: 'attempted, not kept',
  open: 'open',
};

/** Ordered repair plan produced by the (deterministic) planner. */
export function PlanPanel({ plan }: { plan: RepairPlan }) {
  return (
    <section className="panel flex flex-col p-4" aria-labelledby="plan-title">
      <div className="mb-3 flex items-center justify-between">
        <h2 id="plan-title" className="font-display text-lg text-bone">
          Repair plan
        </h2>
        <span className="font-mono text-[11px] text-dust">
          {plan.summary.autoRepair} auto · {plan.summary.aiAssisted ?? 0} AI-assisted ·{' '}
          {plan.summary.humanReview} review · {plan.summary.informational} info
        </span>
      </div>
      <ol className="-mr-2 max-h-[520px] space-y-1.5 overflow-y-auto pr-2">
        {plan.items.length === 0 && <li className="text-sm text-dust">Nothing to repair.</li>}
        {plan.items.slice(0, 200).map((i) => (
          <li key={i.id} className="rounded-md border border-moss bg-crypt/50 px-3 py-2">
            <div className="flex items-start gap-2">
              <span className="w-8 shrink-0 font-mono text-[11px] text-dust">{i.id}</span>
              <span
                className={`mt-px shrink-0 rounded-sm px-1.5 font-mono text-[10px] uppercase ring-1 ${SEVERITY_META[i.severity].className}`}
              >
                {i.severity}
              </span>
              <span className="min-w-0 flex-1 text-sm text-bone">
                {i.project ? <span className="text-dust">[{i.project}] </span> : null}
                {i.title}
              </span>
            </div>
            <p className="mt-1 pl-10 font-mono text-[11px] text-dust">
              <span className={ACTION[i.action].className}>{ACTION[i.action].label}</span> · risk {i.risk} ·{' '}
              <span className={i.status === 'repaired' ? 'text-pulse' : ''}>{STATUS[i.status]}</span>
              {i.dependsOn.length > 0 && ` · after ${i.dependsOn.join(', ')}`}
              {i.conflictsWith.length > 0 && ` · same file as ${i.conflictsWith.join(', ')}`}
            </p>
            <p className="mt-0.5 pl-10 text-xs text-ash">{i.reason}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

const KIND: Record<AgentRunRecord['kind'], string> = {
  deterministic: 'rules',
  llm: 'AI model',
  sandbox: 'sandbox',
};

const RUN_STATUS: Record<AgentRunRecord['status'], string> = {
  completed: 'text-pulse',
  rejected: 'text-candle',
  failed: 'text-ember',
  skipped: 'text-dust',
};

/** Recorded agent runs, newest first. Only real runs appear here: nothing is simulated. */
export function AgentActivity({ agents, live }: { agents: AgentRunRecord[]; live: boolean }) {
  const latest = [...agents].reverse();
  return (
    <section className="panel flex flex-col p-4" aria-labelledby="agents-title">
      <div className="mb-3 flex items-center justify-between">
        <h2 id="agents-title" className="font-display text-lg text-bone">
          Agent activity
        </h2>
        {live && latest[0] && (
          <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-widest text-pulse">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-pulse" /> {latest[0].role}
          </span>
        )}
      </div>
      <ol className="-mr-2 max-h-[520px] space-y-1.5 overflow-y-auto pr-2" aria-live="polite">
        {latest.length === 0 && <li className="text-sm text-dust">No agent has run yet.</li>}
        {latest.slice(0, 200).map((a) => (
          <li key={a.seq} className="rounded-md border border-moss bg-crypt/50 px-3 py-2">
            <p className="font-mono text-[11px] text-dust">
              #{a.seq} <span className="text-bone">{a.role}</span> · {KIND[a.kind]}
              {a.model ? ` (${a.model})` : ''} · <span className={RUN_STATUS[a.status]}>{a.status}</span> ·{' '}
              {(a.durationMs / 1000).toFixed(1)}s
              {a.promptTokens !== undefined && ` · ${a.promptTokens + (a.completionTokens ?? 0)} tokens`}
            </p>
            <p className="mt-0.5 break-words text-xs text-ash">{a.summary}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
