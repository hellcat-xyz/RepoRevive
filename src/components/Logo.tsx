/** Pulse-line mark used in the header and footer. */
export function LogoMark({ className = 'h-4 w-7' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 20" className={`text-pulse ${className}`} fill="none" aria-hidden="true">
      <path
        d="M0 12h8l2-4 3 10 4-18 3 12h12"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ filter: 'drop-shadow(0 0 3px rgba(109,255,168,.6))' }}
      />
    </svg>
  );
}

export function Wordmark({ className = '' }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <LogoMark />
      <span className="font-display text-xl tracking-[0.18em] text-bone">RepoRevive</span>
    </span>
  );
}
