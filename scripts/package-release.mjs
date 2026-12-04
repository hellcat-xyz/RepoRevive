#!/usr/bin/env node
// Build the downloadable source release: release/reporevive-v<version>.zip plus a SHA-256 file and a file list.
// Usage: node scripts/package-release.mjs   (or: npm run release:package)
//
// The archive is built by git from a temporary index of the working tree, so it contains exactly the files git
// would track: everything in .gitignore (.env, node_modules, .next, .data, build output, test results) is left out
// automatically. IDE metadata is excluded explicitly. The real index, HEAD and the working tree are not modified.
// The script then refuses to finish if a forbidden path or a credential-like string made it into the archive.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const name = `reporevive-v${version}`;
const outDir = path.join(root, 'release');

/** Paths that must never be shipped, whatever .gitignore says. */
const EXCLUDE = ['.idea', 'release'];
const FORBIDDEN = [
  /(^|\/)\.env$/,
  /(^|\/)\.env\.(?!example$)[^/]+$/,
  /(^|\/)node_modules\//,
  /(^|\/)\.next(-e2e)?\//,
  /(^|\/)\.data\//,
  /(^|\/)(test-results|playwright-report|blob-report|coverage)\//,
  /\.tsbuildinfo$/,
  /(^|\/)\.idea\//,
  /^release\//,
  /\.(pem|key|p12|pfx|sqlite|db|dump)$/i,
  // Log files only as committed diagnosis fixtures.
  /^(?!tests\/fixtures\/).*\.log$/i,
];
/** Real credential formats. The listed files contain detector regexes or obviously fake test values. */
const TOKEN_RE =
  '(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,}|sk-[A-Za-z0-9]{32,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----)';
const TOKEN_ALLOWED = new Set([
  'src/engine/intel/secrets.ts',
  'tests/unit/github-auth.test.ts',
  'tests/unit/intel-security.test.ts',
]);

const tmp = mkdtempSync(path.join(os.tmpdir(), 'rr-release-'));
const env = { ...process.env, GIT_INDEX_FILE: path.join(tmp, 'index') };
const git = (args, opts = {}) =>
  execFileSync('git', args, { cwd: root, env, encoding: 'utf8', maxBuffer: 64 << 20, ...opts });

try {
  const head = git(['rev-parse', 'HEAD']).trim();
  const dirty = git(['status', '--porcelain'], { env: process.env }).trim().length > 0;

  git(['add', '-A', '--', '.']);
  // Removing from the temporary index (not a pathspec exclude) also works for paths .gitignore already covers.
  git(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...EXCLUDE]);
  const tree = git(['write-tree']).trim();
  const files = git(['ls-tree', '-r', '--name-only', tree]).split('\n').filter(Boolean);

  const bad = files.filter((f) => FORBIDDEN.some((re) => re.test(f)));
  if (bad.length) throw new Error(`Forbidden paths in the release:\n  ${bad.join('\n  ')}`);

  let hits = [];
  try {
    hits = git(['grep', '-l', '-I', '-E', TOKEN_RE, tree])
      .split('\n')
      .filter(Boolean)
      .map((l) => l.slice(tree.length + 1));
  } catch (err) {
    if (err.status !== 1) throw err; // 1 = no match
  }
  const leaked = hits.filter((f) => !TOKEN_ALLOWED.has(f));
  if (leaked.length) throw new Error(`Credential-like content in:\n  ${leaked.join('\n  ')}`);

  mkdirSync(outDir, { recursive: true });
  const zip = path.join(outDir, `${name}.zip`);
  rmSync(zip, { force: true });
  git(['archive', '--format=zip', `--prefix=${name}/`, '-o', zip, tree]);

  const sha = createHash('sha256').update(readFileSync(zip)).digest('hex');
  writeFileSync(`${zip}.sha256`, `${sha}  ${name}.zip\n`);
  writeFileSync(path.join(outDir, `${name}.files.txt`), files.join('\n') + '\n');

  console.info(`Wrote release/${name}.zip (${files.length} files)`);
  console.info(`SHA-256 ${sha}`);
  console.info(`Source: ${head}${dirty ? ' + uncommitted changes (commit before publishing)' : ''}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
