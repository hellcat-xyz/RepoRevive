import type { FixStrategy } from '../types';

/** Replace the quoted import specifier `from` with `to` in JS/TS source. Pure; null when nothing changes. */
export function rewriteSpecifier(text: string, from: string, to: string): string | null {
  const esc = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Only module-specifier positions: from '…', import('…'), require('…'), export … from '…', bare import '…'.
  const re = new RegExp(
    `((?:\\bfrom|\\bimport|\\brequire\\s*\\(|\\bimport\\s*\\()\\s*)(['"\`])${esc}\\2`,
    'g',
  );
  const next = text.replace(re, (_m, pre: string, q: string) => `${pre}${q}${to}${q}`);
  return next === text ? null : next;
}

/**
 * Letter-case-only repair of a broken relative import: the target exists, only the case differs. The file
 * is never created or renamed; only the import specifier is rewritten, then the project is re-verified.
 */
export const npmImportCaseFix: FixStrategy = {
  id: 'npm-import-case',
  handles: ['broken-import'],
  invasiveness: 1,
  async propose(issue, ctx) {
    const d = issue.data ?? {};
    if (!d.file || !d.spec || !d.fixSpec) {
      ctx.log(`No letter-case-only fix for "${d.spec ?? '?'}" in ${d.file ?? '?'}.`);
      return [];
    }
    const text = await ctx.ws.current(d.file);
    const next = text === null ? null : rewriteSpecifier(text, d.spec, d.fixSpec);
    if (next === null) return [];
    return [
      {
        strategyId: this.id,
        title: `Fix import case in ${d.file}: "${d.spec}" → "${d.fixSpec}"`,
        rationale: `"${d.spec}" does not exist at that exact path, but "${d.fixSpec}" does. Linux file systems (and CI) are case-sensitive, so the import fails there even if it works on Windows or macOS.`,
        edits: [{ path: d.file, content: next }],
        kind: 'runtime',
      },
    ];
  },
};
