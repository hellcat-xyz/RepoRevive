import { EcgMonitor } from '@/components/EcgMonitor';
import { GraveyardScene } from '@/components/GraveyardScene';
import { HeroTitle } from '@/components/HeroTitle';
import { Wordmark } from '@/components/Logo';
import { RecentGraves } from '@/components/RecentGraves';
import { ResurrectForm } from '@/components/ResurrectForm';

const RITES = [
  {
    n: 'I',
    title: 'Exhume',
    body: 'The repository is shallow-cloned into a locked-down Docker sandbox: no capabilities, read-only root, resource limits.',
  },
  {
    n: 'II',
    title: 'Autopsy',
    body: 'Install, build, and test run untouched to record a baseline. Failures are classified: peer conflicts, dead git:// URLs, node-gyp, OpenSSL 3, missing modules.',
  },
  {
    n: 'III',
    title: 'Resurrect',
    body: 'One targeted fix at a time, least invasive first, with era-matched versions. Each fix is re-verified and rolled back if it does not help.',
  },
  {
    n: 'IV',
    title: 'Return',
    body: 'A report separating verified fixes from suggestions, plus a git-compatible .patch. Publishing a draft pull request is opt-in and never merges.',
  },
];

export default function HomePage() {
  return (
    <>
      <section className="relative flex min-h-[100svh] flex-col overflow-hidden">
        <GraveyardScene />
        <div className="relative mx-auto flex w-full max-w-7xl flex-1 flex-col justify-center px-4 pb-16 pt-32 sm:px-6">
          <HeroTitle />
          <div className="mt-10 w-full animate-rise" style={{ animationDelay: '0.24s' }}>
            <ResurrectForm />
          </div>
        </div>

        {/* Flatline strip */}
        <div
          className="relative z-10 border-y border-moss/80 bg-crypt/60 backdrop-blur-sm"
          aria-hidden="true"
        >
          <div className="ecg-grid absolute inset-0 opacity-60" />
          <div className="relative mx-auto flex max-w-7xl items-center gap-6 px-4 sm:px-6">
            <div className="hidden w-36 shrink-0 font-mono text-[11px] uppercase leading-5 tracking-[0.2em] sm:block">
              <div className="animate-flicker text-ember">no pulse</div>
              <div className="text-dust">0 bpm</div>
            </div>
            <EcgMonitor heartbeat={0} health="DEAD" className="h-28 w-full" />
          </div>
        </div>
      </section>

      <section
        id="graveyard"
        className="relative mx-auto max-w-7xl scroll-mt-8 px-4 pb-10 pt-28 sm:px-6"
        aria-labelledby="recent"
      >
        <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
          <div>
            <p className="eyebrow">Fresh graves</p>
            <h2 id="recent" className="mt-3 font-display text-4xl text-bone sm:text-5xl">
              The graveyard
            </h2>
          </div>
          <p className="max-w-md font-serif text-lg italic text-ash">
            Each stone is a project someone loved and walked away from. Open one to see how it came back.
          </p>
        </div>
        <div className="mt-14">
          <RecentGraves />
        </div>
      </section>

      <section id="rites" className="mx-auto max-w-7xl scroll-mt-8 px-4 py-28 sm:px-6" aria-labelledby="how">
        <p className="eyebrow">How it works</p>
        <h2 id="how" className="mt-3 font-display text-4xl text-bone sm:text-5xl">
          The four rites
        </h2>
        <ol className="mt-14 grid gap-px overflow-hidden rounded-sm border border-moss bg-moss md:grid-cols-2 lg:grid-cols-4">
          {RITES.map((r) => (
            <li key={r.n} className="relative bg-vault p-8">
              <span className="font-display text-5xl text-lichen">{r.n}</span>
              <h3 className="mt-6 font-display text-2xl text-bone">{r.title}</h3>
              <p className="mt-3 text-sm leading-relaxed text-ash">{r.body}</p>
              {r.n === 'III' && (
                <div className="mt-6 flex flex-wrap items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider">
                  {['apply', 'install', 'build', 'test'].map((s) => (
                    <span key={s} className="rounded-sm border border-lichen px-1.5 py-0.5 text-ash">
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
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-4 px-4 py-10 sm:flex-row sm:px-6">
          <Wordmark />
          <p className="text-center font-serif text-sm italic text-dust">
            No repo is ever truly dead. Only unmaintained. Untrusted code runs only in sandboxes.
          </p>
        </div>
      </footer>
    </>
  );
}
