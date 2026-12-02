'use client';

import { SquishSwitch } from './SquishSwitch';

export interface JobOptionsValue {
  deepAnalysis: boolean;
  autoRepair: boolean;
}

/** Per-job analysis and repair switches. Both default to on. */
export function JobOptions({
  value,
  onChange,
}: {
  value: JobOptionsValue;
  onChange: (v: JobOptionsValue) => void;
}) {
  return (
    <fieldset className="mt-5 rounded-2xl border border-white/10 bg-crypt-900/60 p-4">
      <legend className="px-2 font-display text-sm text-zinc-200">Analysis</legend>
      <div className="grid gap-3 text-sm text-zinc-300 sm:grid-cols-2">
        <label className="flex items-start gap-2">
          <SquishSwitch
            checked={value.deepAnalysis}
            onChange={(checked) => onChange({ ...value, deepAnalysis: checked })}
          />
          <span>
            Deep analysis
            <span className="block text-xs text-zinc-500">
              Architecture map, security and bug rules, secret scan and OSV vulnerability lookup. Off: file
              inventory only.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2">
          <SquishSwitch
            checked={value.autoRepair}
            onChange={(checked) => onChange({ ...value, autoRepair: checked })}
          />
          <span>
            Automatic repair
            <span className="block text-xs text-zinc-500">
              Apply fixes one at a time and keep only those verification supports. Off: report only, nothing
              is changed.
            </span>
          </span>
        </label>
      </div>
    </fieldset>
  );
}
