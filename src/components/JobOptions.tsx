'use client';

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
          <input
            type="checkbox"
            checked={value.deepAnalysis}
            onChange={(e) => onChange({ ...value, deepAnalysis: e.target.checked })}
            className="mt-1 accent-[#6dffa8]"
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
          <input
            type="checkbox"
            checked={value.autoRepair}
            onChange={(e) => onChange({ ...value, autoRepair: e.target.checked })}
            className="mt-1 accent-[#6dffa8]"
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
