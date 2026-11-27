'use client';

import { motion } from 'framer-motion';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { HEALTH_META } from '@/lib/health';
import type { JobSummary } from '@/lib/types';

function timeAgo(iso: string): string {
  const s = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export function RecentGraves() {
  const [jobs, setJobs] = useState<JobSummary[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch('/api/resurrections', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((b: { jobs: JobSummary[] }) => alive && setJobs(b.jobs))
        .catch(() => alive && setError(true));
    void load();
    const t = setInterval(load, 10_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  if (error && !jobs)
    return (
      <p className="text-center font-serif text-lg italic text-dust">
        The graveyard ledger is unavailable (is the database running?).
      </p>
    );
  if (!jobs) {
    return (
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="h-56 animate-pulse rounded-t-[999px] rounded-b-sm bg-white/[0.03]" />
        ))}
      </div>
    );
  }
  if (jobs.length === 0)
    return (
      <p className="text-center font-serif text-lg italic text-dust">
        No graves disturbed yet. Be the first.
      </p>
    );

  return (
    <ul className="grid grid-cols-2 items-end gap-x-6 gap-y-10 lg:grid-cols-4">
      {jobs.map((j, i) => {
        const m = HEALTH_META[j.health];
        const alive = j.health === 'REVIVED' || j.health === 'PARTIALLY_REVIVED';
        return (
          <motion.li
            key={j.id}
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ delay: i * 0.04, duration: 0.4 }}
          >
            <Link
              href={`/r/${j.id}`}
              className="stone group relative flex h-60 flex-col items-center rounded-b-sm rounded-t-[999px] px-4 pb-5 pt-12 text-center transition duration-500 hover:-translate-y-1.5"
            >
              {alive && (
                <span
                  className="pointer-events-none absolute inset-x-6 -top-2 h-10 rounded-full opacity-0 blur-2xl transition-opacity duration-500 group-hover:opacity-100"
                  style={{ background: m.stroke }}
                />
              )}
              <span className="engraved block font-display text-xs tracking-[0.35em] text-dust">R.I.P.</span>
              <span className="mt-3 block max-w-full truncate font-mono text-[11px] text-dust">
                {j.owner}
              </span>
              <span className="engraved mt-1 block max-w-full truncate font-display text-xl leading-tight text-bone/90">
                {j.name}
              </span>
              <span
                className={`mt-auto inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider ${m.text}`}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ background: m.stroke, boxShadow: `0 0 6px ${m.stroke}` }}
                />
                {m.label}
              </span>
              <span className="mt-1 block font-serif text-sm italic text-ash/80">{timeAgo(j.createdAt)}</span>
            </Link>
          </motion.li>
        );
      })}
    </ul>
  );
}
