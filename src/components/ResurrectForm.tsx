'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { useRouter } from 'next/navigation';
import { useId, useMemo, useState } from 'react';
import { SUPPORTED_ECOSYSTEMS } from '@/lib/ecosystems';
import { parseGitHubUrl } from '@/lib/github';
import { JOB_SETTING_DEFAULTS } from '@/lib/job-settings';
import { JobOptions, type JobOptionsValue } from './JobOptions';
import { PublishOptions, type PublishChoice } from './PublishOptions';
import { useGithub } from './useGithub';

const EXAMPLES = [
  'https://github.com/request/request',
  'https://github.com/bower/bower',
  'https://github.com/expressjs/express',
];

export function ResurrectForm() {
  const router = useRouter();
  const inputId = useId();
  const [url, setUrl] = useState('');
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const github = useGithub();
  const [publish, setPublish] = useState<PublishChoice>({
    mode: JOB_SETTING_DEFAULTS.publishMode,
    allowFork: JOB_SETTING_DEFAULTS.allowFork,
    allowPartial: JOB_SETTING_DEFAULTS.allowPartial,
  });
  const [options, setOptions] = useState<JobOptionsValue>({
    deepAnalysis: JOB_SETTING_DEFAULTS.deepAnalysis,
    autoRepair: JOB_SETTING_DEFAULTS.autoRepair,
  });
  const needsGithub = publish.mode !== 'PATCH_ONLY';
  const blocked = needsGithub && !github.status.connected;
  // Mirrors the server rule: a pull request needs automatic repair, otherwise nothing is published.
  const contradictory = needsGithub && !options.autoRepair;

  const parsed = useMemo(() => parseGitHubUrl(url), [url]);
  const clientError = touched && url.trim() && !parsed.ok ? parsed.error : null;
  const error = serverError ?? clientError;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    setServerError(null);
    if (!parsed.ok) return;
    if (contradictory) {
      setServerError('Turn on automatic repair to create a pull request, or choose Patch only.');
      return;
    }
    if (blocked) {
      setServerError('Connect GitHub first, or choose Patch only.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/resurrections', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          url: parsed.repo.url,
          publishMode: publish.mode,
          allowFork: publish.allowFork,
          allowPartial: publish.allowPartial,
          deepAnalysis: options.deepAnalysis,
          autoRepair: options.autoRepair,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
      if (!res.ok || !body.id) throw new Error(body.error?.message ?? `Request failed (${res.status})`);
      router.push(`/r/${body.id}`);
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Something went wrong.');
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="w-full">
      <label htmlFor={inputId} className="sr-only">
        Public GitHub repository URL
      </label>
      <div
        className={`group relative flex flex-col gap-2 rounded-sm border bg-vault/80 p-1.5 shadow-[0_0_0_1px_rgba(0,0,0,0.4),0_20px_60px_-20px_rgba(0,0,0,0.9)] backdrop-blur transition-colors sm:flex-row sm:items-center ${
          error ? 'border-ember/50' : 'border-lichen focus-within:border-pulse/50'
        }`}
      >
        <div className="pointer-events-none absolute -inset-px -z-10 rounded-sm bg-pulse/10 opacity-0 blur-xl transition-opacity duration-500 group-focus-within:opacity-100" />
        <div className="flex min-w-0 flex-1 items-center gap-3 px-3">
          <svg viewBox="0 0 16 16" className="h-5 w-5 shrink-0 fill-zinc-500" aria-hidden="true">
            <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
          </svg>
          <input
            id={inputId}
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://github.com/owner/abandoned-project"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setServerError(null);
            }}
            onBlur={() => setTouched(true)}
            aria-invalid={Boolean(error)}
            aria-describedby={`${inputId}-hint`}
            className="h-12 w-full min-w-0 bg-transparent font-mono text-sm text-bone placeholder:text-dust focus:outline-none"
          />
        </div>
        <motion.button
          type="submit"
          disabled={submitting || blocked}
          whileHover={{ scale: submitting ? 1 : 1.02 }}
          whileTap={{ scale: 0.98 }}
          className="relative inline-flex h-12 shrink-0 items-center justify-center gap-2 overflow-hidden rounded-sm bg-pulse px-6 font-mono text-sm font-semibold uppercase tracking-wider text-crypt transition-colors hover:bg-ecto-300 disabled:cursor-wait disabled:bg-ecto-500/70"
        >
          <AnimatePresence mode="wait" initial={false}>
            {submitting ? (
              <motion.span
                key="busy"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                className="flex items-center gap-2"
              >
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-crypt-950/30 border-t-crypt-950" />
                Summoning…
              </motion.span>
            ) : (
              <motion.span
                key="idle"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                className="flex items-center gap-2"
              >
                <svg
                  viewBox="0 0 20 20"
                  className="h-4 w-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  aria-hidden="true"
                >
                  <path d="M2 11h4l2-5 3 9 2-4h5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                Exhume
              </motion.span>
            )}
          </AnimatePresence>
        </motion.button>
      </div>

      <div id={`${inputId}-hint`} className="mt-3 min-h-6 px-1 text-sm" aria-live="polite">
        <AnimatePresence mode="wait">
          {error ? (
            <motion.p
              key="err"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="text-ember"
            >
              {error}
            </motion.p>
          ) : parsed.ok ? (
            <motion.p
              key="ok"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="font-mono text-pulse/80"
            >
              ✓ {parsed.repo.owner}/{parsed.repo.name}
            </motion.p>
          ) : (
            <motion.p
              key="hint"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="flex flex-wrap items-center gap-2 text-dust"
            >
              <span>Public {SUPPORTED_ECOSYSTEMS.map((e) => e.name).join(', ')} repositories. Try</span>
              {EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  onClick={() => {
                    setUrl(ex);
                    setTouched(true);
                  }}
                  className="rounded-sm border border-lichen px-2 py-0.5 font-mono text-xs text-ash transition-colors hover:border-pulse/40 hover:text-pulse"
                >
                  {ex.replace('https://github.com/', '')}
                </button>
              ))}
            </motion.p>
          )}
        </AnimatePresence>
      </div>
      <JobOptions value={options} onChange={setOptions} />
      <PublishOptions
        value={publish}
        onChange={setPublish}
        github={github.status}
        onDisconnect={() => void github.disconnect()}
      />

      <ul
        className="mt-4 flex flex-wrap items-center gap-2 text-xs text-zinc-400"
        aria-label="Supported ecosystems"
      >
        {SUPPORTED_ECOSYSTEMS.map((e) => (
          <li key={e.id} title={e.repairs} className="rounded-sm border border-lichen px-3 py-1">
            <span className="font-medium text-bone">{e.name}</span>
            <span className="text-zinc-500"> · {e.managers.join(', ')}</span>
          </li>
        ))}
      </ul>
    </form>
  );
}
