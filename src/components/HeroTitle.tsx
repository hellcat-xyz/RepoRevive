/** Server-rendered hero copy. Entrance uses CSS so the text is visible even before JS hydrates. */
export function HeroTitle() {
  return (
    <>
      <p className="animate-rise font-mono text-xs uppercase tracking-[0.3em] text-pulse/80">
        Necromancy for abandoned repositories
      </p>
      <h1
        className="mt-6 max-w-4xl animate-rise font-display text-6xl leading-[0.95] text-bone sm:text-7xl lg:text-8xl"
        style={{ animationDelay: '0.08s' }}
      >
        Raise the dead repo.
      </h1>
      <p
        className="mt-6 max-w-xl animate-rise font-serif text-xl italic leading-relaxed text-ash"
        style={{ animationDelay: '0.16s' }}
      >
        Paste the URL of a project that stopped working. RepoRevive finds out why it died, repairs it one
        verified fix at a time, and hands back a patch you can apply today.
      </p>
    </>
  );
}
