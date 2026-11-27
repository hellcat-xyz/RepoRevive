import { useEffect, useRef, useState } from "react";
import {
  Boxes,
  Check,
  Cpu,
  FastForward,
  LoaderCircle,
  Minus,
  PackageX,
  RotateCcw,
  Star,
  Undo2,
  Workflow,
  X,
} from "lucide-react";
import { Heartbeat } from "./Heartbeat";
import { Wordmark } from "./Wordmark";
import { Results } from "./Results";
import { STAGES, type Category, type Phase, type StageStatus } from "../lib/simulation";
import type { FixRun, RevivalState } from "../lib/useRevival";

const PHASES: { id: Phase; label: string }[] = [
  { id: "exhuming", label: "Exhume" },
  { id: "autopsy", label: "Autopsy" },
  { id: "resurrecting", label: "Resurrect" },
  { id: "revived", label: "Return" },
];

const CATEGORY: Record<Category, { icon: typeof Cpu; label: string }> = {
  install: { icon: PackageX, label: "Broken install" },
  deps: { icon: Boxes, label: "Outdated deps" },
  ci: { icon: Workflow, label: "Stale CI" },
  runtime: { icon: Cpu, label: "Runtime" },
};

const ROMAN = ["I", "II", "III", "IV", "V", "VI"];

function statusOf(state: RevivalState) {
  if (state.phase === "revived") return { label: "Alive", tone: "text-pulse" };
  if (state.phase === "exhuming") return { label: "Flatline", tone: "text-ember animate-flicker" };
  if (state.phase === "autopsy") return { label: "Faint pulse", tone: "text-candle" };
  if (state.vitality < 0.5) return { label: "Weak pulse", tone: "text-candle" };
  return { label: "Recovering", tone: "text-pulse" };
}

export function Theatre({
  state,
  onReset,
  onSkip,
}: {
  state: RevivalState;
  onReset: () => void;
  onSkip: () => void;
}) {
  const repo = state.repo!;
  const resultsRef = useRef<HTMLDivElement>(null);
  const revived = state.phase === "revived";
  const [skipping, setSkipping] = useState(false);

  useEffect(() => {
    if (revived) resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [revived]);

  return (
    <div className="min-h-screen pb-24">
      <header className="sticky top-0 z-30 border-b border-moss bg-crypt/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-6 px-6 py-4">
          <button onClick={onReset} aria-label="Back to the graveyard">
            <Wordmark />
          </button>
          <PhaseStepper phase={state.phase} />
          <div className="flex items-center gap-2">
            {!revived && (
              <button
                onClick={() => {
                  setSkipping(true);
                  onSkip();
                }}
                disabled={skipping}
                className="inline-flex items-center gap-2 rounded-sm border border-lichen px-3 py-2 font-mono text-xs uppercase tracking-wider text-ash transition hover:border-ash hover:text-bone disabled:opacity-40"
              >
                <FastForward className="size-3.5" />
                <span className="hidden sm:inline">{skipping ? "Hastening" : "Hasten ritual"}</span>
              </button>
            )}
            <button
              onClick={onReset}
              className="inline-flex items-center gap-2 rounded-sm border border-lichen px-3 py-2 font-mono text-xs uppercase tracking-wider text-ash transition hover:border-ash hover:text-bone"
            >
              <RotateCcw className="size-3.5" />
              <span className="hidden sm:inline">New body</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-6 pt-8">
        <Monitor state={state} />

        <div className="grid gap-6 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
          <div className="space-y-6">
            <RepoTombstone state={state} />
            <Autopsy state={state} />
          </div>
          <div className="space-y-6">
            <Ritual fixes={state.fixes} phase={state.phase} propertyRuns={state.propertyRuns} />
            <Terminal state={state} />
          </div>
        </div>

        <div ref={resultsRef} className="scroll-mt-24">
          {revived && (
            <Results repo={repo} startedAt={state.startedAt} finishedAt={state.finishedAt} />
          )}
        </div>
      </main>
    </div>
  );
}

function PhaseStepper({ phase }: { phase: Phase }) {
  const current = PHASES.findIndex((p) => p.id === phase);
  return (
    <ol className="hidden items-center gap-1 md:flex">
      {PHASES.map((p, i) => {
        const done = i < current || phase === "revived";
        const now = i === current && phase !== "revived";
        return (
          <li key={p.id} className="flex items-center gap-1">
            <span
              className={`flex items-center gap-2 rounded-sm px-2.5 py-1 font-mono text-[11px] uppercase tracking-[0.18em] ${
                now ? "bg-slab text-bone" : done ? "text-pulse/80" : "text-dust"
              }`}
            >
              <span className="font-display text-sm normal-case tracking-normal">{ROMAN[i]}</span>
              {p.label}
            </span>
            {i < PHASES.length - 1 && (
              <span className={`h-px w-5 ${done ? "bg-pulse/40" : "bg-moss"}`} />
            )}
          </li>
        );
      })}
    </ol>
  );
}

/* ------------------------------------------------------------------ */

function Monitor({ state }: { state: RevivalState }) {
  const status = statusOf(state);
  const kept = (id: string) => state.fixes.find((f) => f.id === id)?.status === "kept";
  const tests = state.tests;
  const organs: { label: string; value: string; ok: boolean | null }[] = [
    { label: "Install", value: kept("fix-sass") ? "passes" : "fails", ok: kept("fix-sass") },
    {
      label: "Build",
      value: kept("fix-sass") ? "passes" : "unreached",
      ok: kept("fix-sass") ? true : null,
    },
    {
      label: "Tests",
      value: tests && tests[1] > 0 ? `${tests[0]}/${tests[1]}` : "unreached",
      ok: tests && tests[1] > 0 ? tests[0] === tests[1] : null,
    },
    { label: "Audit", value: kept("fix-lodash") ? "0 high" : "4 high", ok: kept("fix-lodash") },
    { label: "CI", value: kept("fix-ci") ? "actions" : "travis", ok: kept("fix-ci") },
  ];

  return (
    <section
      aria-label="Vital signs"
      className="relative overflow-hidden rounded-sm border border-moss bg-vault shadow-[0_40px_80px_-50px_rgb(0_0_0)]"
    >
      <div className="ecg-grid absolute inset-0" />
      <div className="relative grid lg:grid-cols-[200px_minmax(0,1fr)_220px]">
        <div className="flex flex-row items-end justify-between gap-4 border-b border-moss p-5 lg:flex-col lg:items-start lg:border-r lg:border-b-0">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-dust">Status</p>
            <p className={`mt-1 font-display text-3xl ${status.tone}`}>{status.label}</p>
          </div>
          <div className="text-right lg:text-left">
            <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-dust">
              Heart rate
            </p>
            <p className="mt-1 font-mono text-5xl font-medium tabular-nums text-bone">
              {state.bpm}
              <span className="ml-1.5 text-sm text-dust">bpm</span>
            </p>
          </div>
        </div>

        <div className="relative min-h-44">
          <Heartbeat
            vitality={state.vitality}
            bpm={state.bpm}
            lineWidth={2.25}
            className="absolute inset-0 h-full w-full"
          />
          <span className="absolute top-4 left-5 font-mono text-[10px] uppercase tracking-[0.25em] text-dust">
            Lead II &middot; {state.repo?.name}
          </span>
          <span className="absolute top-4 right-5 font-mono text-[10px] tabular-nums uppercase tracking-[0.25em] text-dust">
            vitality {Math.round(state.vitality * 100)}%
          </span>
        </div>

        <dl className="grid grid-cols-5 border-t border-moss lg:grid-cols-1 lg:border-t-0 lg:border-l">
          {organs.map((o) => (
            <div
              key={o.label}
              className="flex flex-col justify-center gap-0.5 border-r border-moss px-4 py-3 last:border-r-0 lg:flex-row lg:items-center lg:justify-between lg:border-r-0 lg:border-b lg:py-2.5 lg:last:border-b-0"
            >
              <dt className="font-mono text-[10px] uppercase tracking-[0.2em] text-dust">
                {o.label}
              </dt>
              <dd
                className={`font-mono text-xs tabular-nums ${
                  o.ok === true ? "text-pulse" : o.ok === false ? "text-ember" : "text-ash"
                }`}
              >
                {o.value}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */

function RepoTombstone({ state }: { state: RevivalState }) {
  const repo = state.repo!;
  const risen = state.phase === "revived";
  return (
    <section
      aria-label="Repository"
      className="stone relative flex flex-col items-center rounded-t-[999px] rounded-b-sm px-8 pt-14 pb-8 text-center"
    >
      <span
        className={`font-display text-xs tracking-[0.4em] engraved ${risen ? "text-pulse" : "text-dust"}`}
      >
        {risen ? "Risen" : "Here lies"}
      </span>
      <h1 className="mt-4 font-display text-3xl leading-tight break-all text-bone engraved">
        {repo.name}
      </h1>
      <a
        href={repo.url}
        target="_blank"
        rel="noreferrer"
        className="mt-1 font-mono text-xs text-ash underline-offset-4 hover:text-bone hover:underline"
      >
        github.com/{repo.owner}
      </a>
      <p className="mt-5 font-serif text-base text-ash engraved">
        Last commit{" "}
        {repo.lastCommit.toLocaleDateString("en-GB", {
          day: "numeric",
          month: "long",
          year: "numeric",
        })}
      </p>
      <p className="mt-1 font-mono text-xs text-dust">
        {repo.daysDead.toLocaleString()} days in the ground
      </p>
      <div className="my-6 h-px w-16 bg-lichen" />
      <p className="font-serif text-lg italic text-bone/80">&ldquo;{repo.lastMessage}&rdquo;</p>
      <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.25em] text-dust">last words</p>
      <div className="mt-6 flex gap-5 font-mono text-xs text-ash">
        <span className="inline-flex items-center gap-1.5">
          <Star className="size-3.5" /> {repo.stars.toLocaleString()}
        </span>
        <span>{repo.dependents} dependents</span>
        <span>node {repo.nodeAtDeath}</span>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */

function Autopsy({ state }: { state: RevivalState }) {
  return (
    <section aria-label="Autopsy" className="rounded-sm border border-moss bg-vault">
      <div className="flex items-center justify-between border-b border-moss px-5 py-4">
        <h2 className="font-display text-xl text-bone">Autopsy</h2>
        <span className="font-mono text-[11px] text-dust">
          {state.diagnoses.length} causes of death
        </span>
      </div>
      {state.diagnoses.length === 0 ? (
        <p className="px-5 py-8 font-serif italic text-dust">The examination has not begun.</p>
      ) : (
        <ul className="divide-y divide-moss">
          {state.diagnoses.map((d) => {
            const fix = state.fixes.find((f) => f.diagnosisId === d.id);
            const repaired = fix?.status === "kept";
            const Icon = CATEGORY[d.category].icon;
            return (
              <li key={d.id} className="animate-rise px-5 py-4">
                <div className="flex items-start gap-3">
                  <Icon
                    className={`mt-0.5 size-4 shrink-0 ${repaired ? "text-pulse" : "text-dust"}`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-dust">
                        {CATEGORY[d.category].label}
                      </span>
                      {repaired ? (
                        <span className="rounded-sm bg-pulse/10 px-1.5 py-px font-mono text-[10px] uppercase tracking-wider text-pulse">
                          repaired
                        </span>
                      ) : (
                        <span
                          className={`rounded-sm px-1.5 py-px font-mono text-[10px] uppercase tracking-wider ${
                            d.severity === "chronic"
                              ? "bg-candle/10 text-candle"
                              : "bg-ember/10 text-ember"
                          }`}
                        >
                          {d.severity}
                        </span>
                      )}
                    </div>
                    <p
                      className={`mt-1 text-sm ${repaired ? "text-ash line-through decoration-dust" : "text-bone"}`}
                    >
                      {d.title}
                    </p>
                    <p className="mt-1.5 font-mono text-[11px] leading-relaxed break-words text-dust">
                      {d.evidence}
                    </p>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */

function StagePip({ stage, status }: { stage: string; status: StageStatus }) {
  const styles: Record<StageStatus, string> = {
    pending: "border-moss text-dust",
    running: "border-candle/60 text-candle",
    pass: "border-pulse/40 bg-pulse/5 text-pulse",
    fail: "border-ember/60 bg-ember/10 text-ember",
    skipped: "border-moss text-dust/70 border-dashed",
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-sm border px-2 py-1 font-mono text-[10px] uppercase tracking-wider ${styles[status]}`}
      title={`${stage}: ${status}`}
    >
      {status === "running" && <LoaderCircle className="size-3 animate-spin" />}
      {status === "pass" && <Check className="size-3" />}
      {status === "fail" && <X className="size-3" />}
      {status === "skipped" && <Minus className="size-3" />}
      {status === "pending" && <span className="size-1.5 rounded-full bg-lichen" />}
      {stage}
    </span>
  );
}

function Ritual({
  fixes,
  phase,
  propertyRuns,
}: {
  fixes: FixRun[];
  phase: Phase;
  propertyRuns: number;
}) {
  const keptCount = fixes.filter((f) => f.status === "kept").length;
  const reverted = fixes.reduce(
    (n, f) => n + f.attempts.filter((a) => a.outcome === "reverted").length,
    0,
  );
  const waiting = phase === "exhuming" || phase === "autopsy";

  return (
    <section aria-label="Resurrection" className="rounded-sm border border-moss bg-vault">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-moss px-5 py-4">
        <h2 className="font-display text-xl text-bone">The resurrection</h2>
        <div className="flex items-center gap-4 font-mono text-[11px]">
          <span className="text-pulse">{keptCount} kept</span>
          <span className="text-ember">{reverted} reverted</span>
          <span
            className="hidden text-dust sm:inline"
            title="Property: a kept fix passed every stage"
          >
            property checks {propertyRuns.toLocaleString()}
          </span>
        </div>
      </div>
      <ol className="divide-y divide-moss">
        {fixes.map((f, i) => {
          const active = f.status === "active";
          return (
            <li
              key={f.id}
              className={`relative px-5 py-4 transition ${active ? "bg-slab" : ""} ${
                f.status === "queued" ? "opacity-45" : ""
              }`}
            >
              {active && <span className="absolute inset-y-0 left-0 w-0.5 bg-candle" />}
              {f.status === "kept" && (
                <span className="absolute inset-y-0 left-0 w-0.5 bg-pulse/60" />
              )}
              <div className="flex items-center gap-4">
                <span className="w-7 shrink-0 font-display text-lg text-lichen">{ROMAN[i]}</span>
                <span className="flex-1 text-sm text-bone">{f.title}</span>
                <span
                  className={`font-mono text-[10px] uppercase tracking-[0.2em] ${
                    f.status === "kept" ? "text-pulse" : active ? "text-candle" : "text-dust"
                  }`}
                >
                  {f.status === "queued"
                    ? waiting
                      ? "awaiting autopsy"
                      : "queued"
                    : f.status === "active"
                      ? "verifying"
                      : f.status}
                </span>
              </div>
              {f.attempts.length > 0 && (
                <div className="mt-3 space-y-3 pl-11">
                  {f.attempts.map((a, ai) => (
                    <div key={ai} className={a.outcome === "reverted" ? "opacity-80" : ""}>
                      <div className="flex flex-wrap items-center gap-2">
                        <code
                          className={`font-mono text-xs ${a.outcome === "reverted" ? "text-ash line-through decoration-ember/60" : "text-ash"}`}
                        >
                          {a.label}
                        </code>
                        {a.outcome === "reverted" && (
                          <span className="inline-flex items-center gap-1 rounded-sm bg-ember/10 px-1.5 py-px font-mono text-[10px] uppercase tracking-wider text-ember">
                            <Undo2 className="size-3" /> reverted
                          </span>
                        )}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {STAGES.map((s) => (
                          <StagePip key={s} stage={s} status={a.stages[s]} />
                        ))}
                      </div>
                      {a.outcome === "reverted" && a.failMessage && (
                        <p className="mt-2 font-mono text-[11px] text-ember/80">{a.failMessage}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/* ------------------------------------------------------------------ */

const LOG_TONE = {
  cmd: "text-bone",
  info: "text-ash",
  ok: "text-pulse",
  err: "text-ember",
  warn: "text-candle",
  dim: "text-dust",
  rite: "text-bone font-semibold",
} as const;

function Terminal({ state }: { state: RevivalState }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.logs.length]);

  return (
    <section
      aria-label="Sandbox log"
      className="overflow-hidden rounded-sm border border-moss bg-crypt"
    >
      <div className="flex items-center justify-between border-b border-moss px-5 py-3">
        <span className="font-mono text-xs text-ash">
          sandbox &middot; node v20.15.1 &middot; npm 10.7.0
        </span>
        <span className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.2em] text-dust">
          <span
            className={`size-1.5 rounded-full ${state.phase === "revived" ? "bg-pulse" : "animate-pulse bg-candle"}`}
          />
          {state.phase === "revived" ? "idle" : "live"}
        </span>
      </div>
      <div
        ref={ref}
        className="scrollbar-thin h-80 overflow-y-auto px-5 py-4 font-mono text-[12px] leading-6"
        role="log"
        aria-live="polite"
      >
        {state.logs.map((l) => (
          <div key={l.id} className={`whitespace-pre-wrap break-words ${LOG_TONE[l.level]}`}>
            {l.level === "cmd" && <span className="text-pulse/70">$ </span>}
            {l.level === "rite" && <span className="text-dust">{"\u2020"} </span>}
            {l.text}
          </div>
        ))}
        {state.phase !== "revived" && (
          <span className="inline-block h-4 w-2 translate-y-0.5 animate-pulse bg-ash/70" />
        )}
      </div>
    </section>
  );
}
