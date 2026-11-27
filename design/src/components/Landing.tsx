import { useState, type FormEvent } from "react";
import { ArrowRight, CornerDownLeft } from "lucide-react";
import { Heartbeat } from "./Heartbeat";
import { Wordmark } from "./Wordmark";
import { parseRepo } from "../lib/simulation";

const HERO_IMG =
  "https://images.unsplash.com/photo-1707051772724-d976e49c785b?crop=entropy&cs=tinysrgb&fit=max&fm=jpg&q=80&w=2000";

const GRAVES = [
  {
    repo: "hollowmere/grave-lint",
    born: 2014,
    died: 2019,
    cause: "node-sass would not build",
    h: "h-60",
  },
  {
    repo: "ashgrove/wraith-router",
    born: 2015,
    died: 2018,
    cause: "babel 6 and a dead CI",
    h: "h-72",
  },
  { repo: "oldfen/marrow-cli", born: 2016, died: 2020, cause: "jest 23 on Node 20", h: "h-64" },
  { repo: "thornbury/sexton-utils", born: 2013, died: 2017, cause: "lodash advisories", h: "h-56" },
];

const RITES = [
  {
    n: "I",
    title: "Exhume",
    body: "Clone the repo into a sandbox on current Node LTS and try a clean install, exactly as a newcomer would.",
  },
  {
    n: "II",
    title: "Autopsy",
    body: "Read install errors, engine pins, outdated and vulnerable dependencies, and stale CI to name every cause of death.",
  },
  {
    n: "III",
    title: "Resurrect",
    body: "Apply one fix at a time. Reinstall, rebuild and rerun the tests. A fix is kept only if everything still passes, otherwise it is reverted.",
  },
  {
    n: "IV",
    title: "Return",
    body: "Hand back a single git patch and a report on what died, what was repaired and which attempts were rejected.",
  },
];

export function Landing({ onRevive }: { onRevive: (url: string) => boolean }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const valid = parseRepo(url) !== null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!onRevive(url))
      setError("That does not look like a GitHub repository. Try github.com/owner/name.");
  };

  return (
    <div className="min-h-screen">
      <header className="absolute inset-x-0 top-0 z-20">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-6">
          <Wordmark />
          <nav className="hidden items-center gap-8 font-mono text-xs uppercase tracking-[0.2em] text-ash md:flex">
            <a href="#graveyard" className="transition hover:text-bone">
              Graveyard
            </a>
            <a href="#rites" className="transition hover:text-bone">
              The rites
            </a>
          </nav>
        </div>
      </header>

      {/* Hero */}
      <section className="relative flex min-h-[94vh] flex-col overflow-hidden">
        <img
          src={HERO_IMG}
          alt="Tombstones fading into fog in an old graveyard"
          className="absolute inset-0 h-full w-full object-cover opacity-30 grayscale"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-crypt/70 via-crypt/30 to-crypt" />
        <div className="absolute inset-0 bg-[radial-gradient(70%_50%_at_50%_45%,transparent,rgb(5_7_6/0.85))]" />
        <div className="pointer-events-none absolute inset-x-0 bottom-20 h-80 overflow-hidden">
          <div className="mist animate-drift absolute inset-y-0 left-0 w-[200%]" />
          <div className="mist animate-drift-slow absolute inset-y-0 left-0 w-[200%] translate-y-10 opacity-70" />
        </div>

        <div className="relative z-10 mx-auto flex w-full max-w-7xl flex-1 flex-col justify-center px-6 pt-32 pb-10">
          <p className="animate-rise font-mono text-xs uppercase tracking-[0.3em] text-pulse/80">
            Necromancy for abandoned Node projects
          </p>
          <h1 className="animate-rise mt-6 max-w-4xl font-display text-6xl leading-[0.95] text-bone [animation-delay:80ms] sm:text-7xl lg:text-8xl">
            Raise the dead repo.
          </h1>
          <p className="animate-rise mt-6 max-w-xl font-serif text-xl italic leading-relaxed text-ash [animation-delay:160ms]">
            Paste the URL of a project that stopped working. RepoRevive finds out why it died, repairs
            it one verified fix at a time, and hands back a patch you can apply today.
          </p>

          <form onSubmit={submit} className="animate-rise mt-10 max-w-2xl [animation-delay:240ms]">
            <label htmlFor="repo-url" className="sr-only">
              GitHub repository URL
            </label>
            <div className="group flex items-stretch rounded-sm border border-lichen bg-vault/80 shadow-[0_0_0_1px_rgb(0_0_0/0.4),0_20px_60px_-20px_rgb(0_0_0/0.9)] backdrop-blur transition focus-within:border-pulse/50 focus-within:shadow-[0_0_0_4px_rgb(109_255_168/0.08)]">
              <span className="hidden items-center border-r border-lichen px-4 font-mono text-sm text-dust sm:flex">
                git clone
              </span>
              <input
                id="repo-url"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setError("");
                }}
                placeholder="https://github.com/owner/abandoned-repo"
                spellCheck={false}
                autoComplete="off"
                className="min-w-0 flex-1 bg-transparent px-4 py-4 font-mono text-sm text-bone placeholder:text-dust focus:outline-none"
              />
              <button
                type="submit"
                className="m-1.5 inline-flex items-center gap-2 rounded-sm bg-pulse px-5 font-mono text-sm font-semibold uppercase tracking-wider text-crypt transition hover:bg-[#8dffbd] active:translate-y-px"
              >
                Exhume
                <ArrowRight className="size-4" />
              </button>
            </div>
            <div className="mt-3 flex min-h-5 items-center gap-2 font-mono text-xs">
              {error ? (
                <span className="text-ember">{error}</span>
              ) : valid ? (
                <span className="inline-flex items-center gap-1.5 text-pulse/80">
                  <CornerDownLeft className="size-3.5" /> body located. press enter to begin.
                </span>
              ) : (
                <span className="text-dust">
                  Accepts full URLs or owner/name. Node and npm projects only.
                </span>
              )}
            </div>
          </form>
        </div>

        {/* Flatline strip */}
        <div className="relative z-10 border-y border-moss/80 bg-crypt/60 backdrop-blur-sm">
          <div className="ecg-grid absolute inset-0 opacity-60" />
          <div className="relative mx-auto flex max-w-7xl items-center gap-6 px-6">
            <div className="hidden w-36 shrink-0 font-mono text-[11px] uppercase leading-5 tracking-[0.2em] sm:block">
              <div className={valid ? "text-candle" : "animate-flicker text-ember"}>
                {valid ? "faint signal" : "no pulse"}
              </div>
              <div className="text-dust">{valid ? "30" : "0"} bpm</div>
            </div>
            <Heartbeat vitality={valid ? 0.14 : 0} bpm={valid ? 30 : 0} className="h-28 w-full" />
          </div>
        </div>
      </section>

      {/* Graveyard */}
      <section id="graveyard" className="relative mx-auto max-w-7xl px-6 pt-28 pb-10">
        <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.3em] text-dust">Fresh graves</p>
            <h2 className="mt-3 font-display text-4xl text-bone sm:text-5xl">The graveyard</h2>
          </div>
          <p className="max-w-md font-serif text-lg italic text-ash">
            Each stone is a project someone loved and walked away from. Choose one to watch it come
            back.
          </p>
        </div>

        <div className="relative mt-14 grid grid-cols-2 items-end gap-x-6 gap-y-10 lg:grid-cols-4">
          {GRAVES.map((g) => (
            <button
              key={g.repo}
              onClick={() => onRevive(g.repo)}
              className={`stone group relative flex ${g.h} flex-col items-center rounded-t-[999px] rounded-b-sm px-5 pt-12 pb-6 text-center transition duration-500 hover:-translate-y-1.5 focus-visible:outline-2 focus-visible:outline-pulse`}
            >
              <span className="font-display text-xs tracking-[0.35em] text-dust engraved">
                R.I.P.
              </span>
              <span className="mt-4 font-display text-xl leading-tight text-bone/90 engraved break-all">
                {g.repo.split("/")[1]}
              </span>
              <span className="mt-1 font-mono text-[11px] text-dust">{g.repo.split("/")[0]}</span>
              <span className="mt-3 font-serif text-sm text-ash engraved">
                {g.born} &ndash; {g.died}
              </span>
              <span className="mt-auto font-serif text-sm italic text-ash/80">{g.cause}</span>
              <span className="absolute inset-x-5 bottom-3 translate-y-2 font-mono text-[10px] uppercase tracking-[0.25em] text-pulse opacity-0 transition group-hover:translate-y-0 group-hover:opacity-100">
                revive
              </span>
            </button>
          ))}
          <div className="pointer-events-none absolute inset-x-[-1.5rem] -bottom-6 h-10 bg-gradient-to-b from-moss/70 to-transparent blur-md" />
        </div>
      </section>

      {/* Rites */}
      <section id="rites" className="mx-auto max-w-7xl px-6 py-28">
        <p className="font-mono text-xs uppercase tracking-[0.3em] text-dust">How it works</p>
        <h2 className="mt-3 font-display text-4xl text-bone sm:text-5xl">The four rites</h2>
        <ol className="mt-14 grid gap-px overflow-hidden rounded-sm border border-moss bg-moss md:grid-cols-2 lg:grid-cols-4">
          {RITES.map((r) => (
            <li key={r.n} className="relative bg-vault p-8">
              <span className="font-display text-5xl text-lichen">{r.n}</span>
              <h3 className="mt-6 font-display text-2xl text-bone">{r.title}</h3>
              <p className="mt-3 text-sm leading-relaxed text-ash">{r.body}</p>
              {r.n === "III" && (
                <div className="mt-6 flex flex-wrap items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider">
                  {["apply", "install", "build", "test"].map((s) => (
                    <span
                      key={s}
                      className="rounded-sm border border-lichen px-1.5 py-0.5 text-ash"
                    >
                      {s}
                    </span>
                  ))}
                  <span className="text-dust">then</span>
                  <span className="rounded-sm bg-pulse/10 px-1.5 py-0.5 text-pulse">keep</span>
                  <span className="text-dust">or</span>
                  <span className="rounded-sm bg-ember/10 px-1.5 py-0.5 text-ember">revert</span>
                </div>
              )}
            </li>
          ))}
        </ol>
      </section>

      <footer className="border-t border-moss">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-4 px-6 py-10 sm:flex-row">
          <Wordmark />
          <p className="font-serif text-sm italic text-dust">
            No repo is ever truly dead. Only unmaintained.
          </p>
        </div>
      </footer>
    </div>
  );
}
