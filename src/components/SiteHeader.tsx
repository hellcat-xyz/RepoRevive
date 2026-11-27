import Link from 'next/link';
import { Wordmark } from './Logo';

export function SiteHeader() {
  return (
    <header className="pointer-events-none fixed inset-x-0 top-0 z-40 bg-gradient-to-b from-crypt/80 to-transparent">
      <div className="pointer-events-auto mx-auto flex max-w-7xl items-center justify-between px-4 py-5 sm:px-6">
        <Link href="/" className="rounded-sm" aria-label="RepoRevive home">
          <Wordmark />
        </Link>
        <nav
          aria-label="Primary"
          className="flex items-center gap-6 font-mono text-xs uppercase tracking-[0.2em] text-ash sm:gap-8"
        >
          <Link href="/#graveyard" className="transition-colors hover:text-bone">
            Graveyard
          </Link>
          <Link href="/#rites" className="transition-colors hover:text-bone">
            The rites
          </Link>
        </nav>
      </div>
    </header>
  );
}
