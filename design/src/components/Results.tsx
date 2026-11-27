import { useMemo, useState } from "react";
import { Check, Copy, Download, FileDiff, ScrollText } from "lucide-react";
import { buildPatch, buildReport, getDiagnoses, getFixes, type RepoInfo } from "../lib/simulation";

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function lineTone(line: string) {
  if (line.startsWith("diff --git")) return "text-bone font-semibold mt-4 first:mt-0";
  if (line.startsWith("+++") || line.startsWith("---")) return "text-ash";
  if (line.startsWith("@@")) return "text-candle/80";
  if (line.startsWith("+")) return "bg-pulse/[0.07] text-pulse";
  if (line.startsWith("-")) return "bg-ember/[0.08] text-ember";
  if (line.startsWith("new file") || line.startsWith("deleted file")) return "text-dust";
  return "text-ash/80";
}

export function Results({
  repo,
  startedAt,
  finishedAt,
}: {
  repo: RepoInfo;
  startedAt: number;
  finishedAt: number | null;
}) {
  const [tab, setTab] = useState<"patch" | "report">("patch");
  const [copied, setCopied] = useState(false);
  const patch = useMemo(() => buildPatch(repo), [repo]);
  const report = useMemo(() => buildReport(repo), [repo]);
  const diagnoses = useMemo(() => getDiagnoses(repo), [repo]);
  const fixes = useMemo(() => getFixes(repo), [repo]);
  const lines = patch.trimEnd().split("\n");
  const added = lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length;
  const removed = lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length;
  const files = lines.filter((l) => l.startsWith("diff --git")).length;
  const seconds = finishedAt ? Math.max(1, Math.round((finishedAt - startedAt) / 1000)) : 0;

  const text = tab === "patch" ? patch : report;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section aria-label="Results" className="animate-rise pt-10">
      <div className="flex flex-col justify-between gap-6 border-t border-moss pt-12 md:flex-row md:items-end">
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.3em] text-pulse/80">It lives</p>
          <h2 className="mt-3 font-display text-4xl text-bone sm:text-5xl">
            {repo.name} has a pulse.
          </h2>
          <p className="mt-3 max-w-xl font-serif text-lg italic text-ash">
            Five causes of death repaired in {seconds} seconds. One attempt failed verification and
            was buried again.
          </p>
        </div>
        <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-sm border border-moss bg-moss font-mono">
          {[
            ["files", files, "text-bone"],
            ["added", `+${added}`, "text-pulse"],
            ["removed", `-${removed}`, "text-ember"],
          ].map(([k, v, tone]) => (
            <div key={k as string} className="bg-vault px-5 py-3">
              <dt className="text-[10px] uppercase tracking-[0.2em] text-dust">{k}</dt>
              <dd className={`mt-1 text-xl tabular-nums ${tone}`}>{v}</dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="mt-8 overflow-hidden rounded-sm border border-moss bg-vault">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-moss px-3 py-2">
          <div role="tablist" className="flex gap-1">
            {(
              [
                ["patch", "repo-revive.patch", FileDiff],
                ["report", "REVIVAL_REPORT.md", ScrollText],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={`inline-flex items-center gap-2 rounded-sm px-3 py-2 font-mono text-xs transition ${
                  tab === id ? "bg-slab text-bone" : "text-dust hover:text-ash"
                }`}
              >
                <Icon className="size-3.5" />
                {label}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <button
              onClick={copy}
              className="inline-flex items-center gap-2 rounded-sm border border-lichen px-3 py-2 font-mono text-xs text-ash transition hover:border-ash hover:text-bone"
            >
              {copied ? <Check className="size-3.5 text-pulse" /> : <Copy className="size-3.5" />}
              {copied ? "Copied" : "Copy"}
            </button>
            <button
              onClick={() =>
                tab === "patch"
                  ? download("repo-revive.patch", patch, "text/x-diff")
                  : download("REVIVAL_REPORT.md", report, "text/markdown")
              }
              className="inline-flex items-center gap-2 rounded-sm bg-pulse px-3 py-2 font-mono text-xs font-semibold text-crypt transition hover:bg-[#8dffbd]"
            >
              <Download className="size-3.5" />
              Download
            </button>
          </div>
        </div>

        {tab === "patch" ? (
          <pre className="scrollbar-thin max-h-[560px] overflow-auto py-4 font-mono text-[12.5px] leading-6">
            {lines.map((l, i) => (
              <div key={i} className={`flex px-5 ${lineTone(l)}`}>
                <span className="w-10 shrink-0 select-none pr-4 text-right text-lichen">
                  {i + 1}
                </span>
                <span className="whitespace-pre">{l || " "}</span>
              </div>
            ))}
          </pre>
        ) : (
          <div className="grid gap-px bg-moss md:grid-cols-2">
            <div className="bg-vault p-6">
              <h3 className="font-display text-2xl text-ember/90">What died</h3>
              <ul className="mt-4 space-y-4">
                {diagnoses.map((d) => (
                  <li key={d.id}>
                    <p className="text-sm text-bone">{d.title}</p>
                    <p className="mt-1 font-mono text-[11px] leading-relaxed break-words text-dust">
                      {d.evidence}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
            <div className="bg-vault p-6">
              <h3 className="font-display text-2xl text-pulse">What was repaired</h3>
              <ul className="mt-4 space-y-4">
                {fixes.map((f) => {
                  const kept = f.attempts.find((a) => a.outcome === "kept");
                  const rejected = f.attempts.filter((a) => a.outcome === "reverted");
                  return (
                    <li key={f.id}>
                      <p className="text-sm text-bone">{f.title}</p>
                      <p className="mt-1 font-mono text-[11px] text-pulse/80">{kept?.label}</p>
                      {rejected.map((r) => (
                        <p key={r.label} className="mt-1 font-mono text-[11px] text-dust">
                          rejected first: <span className="line-through">{r.label}</span> (
                          {r.failStage} failed)
                        </p>
                      ))}
                    </li>
                  );
                })}
              </ul>
            </div>
            <div className="bg-vault p-6 md:col-span-2">
              <table className="w-full font-mono text-xs">
                <thead>
                  <tr className="text-left text-[10px] uppercase tracking-[0.2em] text-dust">
                    <th className="pb-3 font-normal">Vital</th>
                    <th className="pb-3 font-normal">Before</th>
                    <th className="pb-3 font-normal">After</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-moss">
                  {[
                    ["npm install", "failed", "passes"],
                    ["npm run build", "not reached", "passes"],
                    ["npm test", "not reached", "142 / 142"],
                    ["npm audit (high)", "4", "0"],
                    ["CI", `travis, node ${repo.nodeAtDeath}`, "actions, node 18/20/22"],
                  ].map(([k, a, b]) => (
                    <tr key={k}>
                      <td className="py-2.5 text-ash">{k}</td>
                      <td className="py-2.5 text-ember/90">{a}</td>
                      <td className="py-2.5 text-pulse">{b}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3 font-mono text-xs text-dust">
        <span>apply it:</span>
        <code className="rounded-sm border border-moss bg-crypt px-3 py-1.5 text-ash">
          git apply repo-revive.patch &amp;&amp; npm install &amp;&amp; npm test
        </code>
      </div>
    </section>
  );
}
