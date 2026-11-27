import type { Workspace } from '../core/workspace';
import { GitIgnore } from './gitignore';
import type { Evidence, ExclusionReason, FileClass, Inventory, InventoryFile } from './types';

export interface InventoryLimits {
  maxFiles: number;
  maxDepth: number;
  /** Absolute deadline (ms since epoch, from `now`). */
  deadline: number;
  now: () => number;
}

/** Always skipped: dependencies, build output, caches, VCS internals. */
export const EXCLUDED_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'bower_components',
  'jspm_packages',
  'vendor',
  'target',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.parcel-cache',
  '.cache',
  'coverage',
  '.nyc_output',
  '.venv',
  'venv',
  'env',
  '__pycache__',
  '.tox',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.gradle',
  '.idea',
  '.vscode',
  'obj',
  '.terraform',
  '.yarn',
  '.pnpm-store',
]);

const LANGUAGE_BY_EXT: Record<string, string> = {
  js: 'JavaScript',
  jsx: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  ts: 'TypeScript',
  tsx: 'TypeScript',
  mts: 'TypeScript',
  cts: 'TypeScript',
  vue: 'Vue',
  svelte: 'Svelte',
  py: 'Python',
  pyi: 'Python',
  rs: 'Rust',
  go: 'Go',
  java: 'Java',
  kt: 'Kotlin',
  kts: 'Kotlin',
  scala: 'Scala',
  groovy: 'Groovy',
  cs: 'C#',
  fs: 'F#',
  vb: 'Visual Basic',
  rb: 'Ruby',
  php: 'PHP',
  c: 'C',
  h: 'C',
  cpp: 'C++',
  cc: 'C++',
  cxx: 'C++',
  hpp: 'C++',
  swift: 'Swift',
  m: 'Objective-C',
  dart: 'Dart',
  lua: 'Lua',
  sh: 'Shell',
  bash: 'Shell',
  ps1: 'PowerShell',
  sql: 'SQL',
  html: 'HTML',
  htm: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  sass: 'SCSS',
  less: 'Less',
};

/** Languages whose imports the architecture graph understands. */
export const GRAPH_LANGUAGES = new Set(['JavaScript', 'TypeScript', 'Python', 'Go', 'Rust', 'Java']);

const BINARY_EXT = new Set(
  'png jpg jpeg gif webp ico bmp tif tiff psd pdf zip gz tgz bz2 xz tar 7z rar jar war ear class exe dll so dylib a o lib bin wasm woff woff2 ttf otf eot mp3 mp4 m4a mov avi mkv webm ogg wav flac sqlite sqlite3 db pyc pyo node pdb snk keystore'.split(
    ' ',
  ),
);

const LOCKFILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'bun.lock',
  'poetry.lock',
  'uv.lock',
  'Pipfile.lock',
  'Cargo.lock',
  'go.sum',
  'gradle.lockfile',
  'packages.lock.json',
  'composer.lock',
  'Gemfile.lock',
]);

const MANIFEST_RE =
  /^(package\.json|pyproject\.toml|requirements[\w.-]*\.txt|setup\.py|setup\.cfg|Pipfile|Cargo\.toml|go\.mod|go\.work|pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|[\w.-]+\.(csproj|fsproj|vbproj|sln)|Directory\.Build\.props|global\.json|composer\.json|Gemfile|deno\.json)$/;

const TEST_PATH_RE =
  /(?:^|\/)(?:tests?|__tests__|spec|specs|e2e|testing)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]+\.py$|_test\.(?:py|go)$|Tests?\.(?:java|kt|cs)$|(?:^|\/)conftest\.py$/i;

const CI_RE =
  /^(?:\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.yml|\.circleci\/config\.ya?ml|Jenkinsfile|\.travis\.yml|azure-pipelines\.ya?ml|bitbucket-pipelines\.yml|\.drone\.yml)$/;

const GENERATED_RE =
  /\.min\.(?:js|css)$|\.map$|(?:^|\/)__generated__\/|\.generated\.\w+$|\.pb\.go$|_pb2(?:_grpc)?\.py$|\.g\.dart$|(?:^|\/)migrations\/\d+[^/]*\.(?:sql)$/;

function ext(name: string): string {
  const i = name.lastIndexOf('.');
  return i <= 0 ? '' : name.slice(i + 1).toLowerCase();
}

export function classify(rel: string): { cls: FileClass; language?: string } {
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  const e = ext(name);
  if (LOCKFILES.has(name)) return { cls: 'lockfile' };
  if (CI_RE.test(rel)) return { cls: 'ci' };
  if (
    /^(?:Dockerfile(?:\.[\w-]+)?|[\w.-]+\.dockerfile|docker-compose[\w.-]*\.ya?ml|compose\.ya?ml|\.dockerignore)$/i.test(
      name,
    )
  )
    return { cls: 'docker' };
  if (/^\.env(?:\.[\w.-]+)?$|\.env$/.test(name)) return { cls: 'env' };
  if (MANIFEST_RE.test(name)) return { cls: 'manifest' };
  if (BINARY_EXT.has(e)) return { cls: 'binary' };
  const language = LANGUAGE_BY_EXT[e];
  if (GENERATED_RE.test(rel)) return { cls: 'generated', language };
  if (language) return { cls: TEST_PATH_RE.test(rel) ? 'test' : 'source', language };
  if (/^(?:md|mdx|rst|adoc|txt)$/.test(e) || /^(?:LICEN[CS]E|CHANGELOG|AUTHORS|CONTRIBUTING)/i.test(name))
    return { cls: 'docs' };
  if (/^(?:json|jsonc|ya?ml|toml|ini|cfg|conf|xml|properties|editorconfig)$/.test(e) || name.startsWith('.'))
    return { cls: 'config' };
  return { cls: 'other' };
}

const MANIFEST_READ_BYTES = 1024 * 1024;

async function readSmall(ws: Workspace, rel: string): Promise<string | null> {
  return ws.read(rel, MANIFEST_READ_BYTES).catch(() => null);
}

function pkgJsonDeps(text: string): { name: string | null; deps: Set<string>; workspaces: boolean } {
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const deps = new Set<string>();
    for (const k of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      const v = j[k];
      if (v && typeof v === 'object') for (const d of Object.keys(v)) deps.add(d);
    }
    return {
      name: typeof j.name === 'string' ? j.name : null,
      deps,
      workspaces: j.workspaces !== undefined,
    };
  } catch {
    return { name: null, deps: new Set(), workspaces: false };
  }
}

const JS_FRAMEWORKS: [string, string][] = [
  ['next', 'Next.js'],
  ['react', 'React'],
  ['vue', 'Vue'],
  ['svelte', 'Svelte'],
  ['@angular/core', 'Angular'],
  ['express', 'Express'],
  ['fastify', 'Fastify'],
  ['koa', 'Koa'],
  ['@nestjs/core', 'NestJS'],
  ['vite', 'Vite'],
  ['typescript', 'TypeScript'],
  ['electron', 'Electron'],
  ['react-native', 'React Native'],
  ['prisma', 'Prisma'],
  ['jest', 'Jest'],
  ['vitest', 'Vitest'],
  ['mocha', 'Mocha'],
];
const TEXT_FRAMEWORKS: { file: RegExp; re: RegExp; name: string }[] = [
  { file: /requirements|pyproject|Pipfile|setup\./, re: /^\s*["']?django\b/im, name: 'Django' },
  { file: /requirements|pyproject|Pipfile|setup\./, re: /^\s*["']?flask\b/im, name: 'Flask' },
  { file: /requirements|pyproject|Pipfile|setup\./, re: /^\s*["']?fastapi\b/im, name: 'FastAPI' },
  { file: /requirements|pyproject|Pipfile|setup\./, re: /\bpytest\b/i, name: 'pytest' },
  { file: /requirements|pyproject|Pipfile|setup\./, re: /\bruff\b/i, name: 'Ruff' },
  { file: /requirements|pyproject|Pipfile|setup\./, re: /\bmypy\b/i, name: 'mypy' },
  { file: /requirements|pyproject|Pipfile|setup\./, re: /\bsqlalchemy\b/i, name: 'SQLAlchemy' },
  { file: /Cargo\.toml/, re: /^\s*actix-web\s*=/m, name: 'Actix Web' },
  { file: /Cargo\.toml/, re: /^\s*axum\s*=/m, name: 'Axum' },
  { file: /Cargo\.toml/, re: /^\s*rocket\s*=/m, name: 'Rocket' },
  { file: /Cargo\.toml/, re: /^\s*tokio\s*=/m, name: 'Tokio' },
  { file: /go\.mod/, re: /github\.com\/gin-gonic\/gin/, name: 'Gin' },
  { file: /go\.mod/, re: /github\.com\/labstack\/echo/, name: 'Echo' },
  { file: /go\.mod/, re: /github\.com\/gofiber\/fiber/, name: 'Fiber' },
  { file: /pom\.xml|build\.gradle/, re: /spring-boot/, name: 'Spring Boot' },
  { file: /pom\.xml|build\.gradle/, re: /junit/i, name: 'JUnit' },
  { file: /\.csproj$/, re: /Microsoft\.NET\.Sdk\.Web/, name: 'ASP.NET Core' },
  { file: /\.csproj$/, re: /xunit|nunit|MSTest/i, name: '.NET test SDK' },
];

function addEvidence(list: Evidence[], name: string, evidence: string) {
  if (!list.some((e) => e.name === name)) list.push({ name, evidence });
}

function packageName(manifest: string, text: string): string | null {
  const base = manifest.slice(manifest.lastIndexOf('/') + 1);
  if (base === 'package.json') return pkgJsonDeps(text).name;
  if (base === 'Cargo.toml') return /\[package\][^[]*?\bname\s*=\s*"([^"]+)"/s.exec(text)?.[1] ?? null;
  if (base === 'go.mod') return /^module\s+(\S+)/m.exec(text)?.[1] ?? null;
  if (base === 'pyproject.toml') return /^\s*name\s*=\s*"([^"]+)"/m.exec(text)?.[1] ?? null;
  if (base === 'pom.xml')
    return (
      /<artifactId>([^<]+)<\/artifactId>/.exec(text.replace(/<parent>[\s\S]*?<\/parent>/, ''))?.[1] ?? null
    );
  if (/\.(?:cs|fs|vb)proj$/.test(base)) return base.replace(/\.\w+proj$/, '');
  return null;
}

const PACKAGE_MANIFESTS =
  /(?:^|\/)(package\.json|pyproject\.toml|Cargo\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|[\w.-]+\.(?:cs|fs|vb)proj)$/;

/**
 * Bounded, read-only inventory of the repository. Goes through `Workspace` only, so symlinks, `..`
 * and oversized reads are refused; `.git` and dependency/build folders are never entered.
 */
export async function buildInventory(ws: Workspace, limits: InventoryLimits): Promise<Inventory> {
  const gitignore = new GitIgnore((await readSmall(ws, '.gitignore')) ?? '');
  const files: InventoryFile[] = [];
  const excluded = new Map<ExclusionReason, { count: number; examples: string[] }>();
  const exclude = (reason: ExclusionReason, rel: string) => {
    const e = excluded.get(reason) ?? { count: 0, examples: [] };
    e.count++;
    if (e.examples.length < 8) e.examples.push(rel);
    excluded.set(reason, e);
  };
  let directories = 0;
  let truncated: Inventory['truncated'] = null;
  const queue: { dir: string; depth: number }[] = [{ dir: '', depth: 0 }];

  while (queue.length) {
    if (limits.now() > limits.deadline) {
      truncated = { reason: 'Analysis time budget reached while listing files.' };
      break;
    }
    const { dir, depth } = queue.shift()!;
    const entries = await ws.list(dir).catch(() => []);
    for (const entry of entries) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.type === 'dir') {
        if (EXCLUDED_DIRS.has(entry.name)) {
          if (entry.name !== '.git') exclude('dependency-or-build-dir', `${rel}/`);
          continue;
        }
        if (gitignore.ignores(rel, true)) {
          exclude('gitignored', `${rel}/`);
          continue;
        }
        if (depth + 1 > limits.maxDepth) {
          exclude('limit', `${rel}/`);
          continue;
        }
        directories++;
        queue.push({ dir: rel, depth: depth + 1 });
        continue;
      }
      if (gitignore.ignores(rel, false)) {
        exclude('gitignored', rel);
        continue;
      }
      if (files.length >= limits.maxFiles) {
        truncated ??= { reason: `File limit of ${limits.maxFiles} reached (ANALYSIS_MAX_FILES).` };
        exclude('limit', rel);
        continue;
      }
      const size = (await ws.size(rel).catch(() => null)) ?? 0;
      const c = classify(rel);
      if (c.cls === 'binary') exclude('binary', rel);
      files.push({ path: rel, size, cls: c.cls, ...(c.language ? { language: c.language } : {}) });
    }
  }

  const byClass: Inventory['byClass'] = {};
  const langs = new Map<string, { files: number; bytes: number }>();
  let bytes = 0;
  for (const f of files) {
    byClass[f.cls] = (byClass[f.cls] ?? 0) + 1;
    bytes += f.size;
    if (f.language && (f.cls === 'source' || f.cls === 'test')) {
      const l = langs.get(f.language) ?? { files: 0, bytes: 0 };
      l.files++;
      l.bytes += f.size;
      langs.set(f.language, l);
    }
  }

  const packageManagers: Evidence[] = [];
  const monorepoTools: Evidence[] = [];
  const frameworks: Evidence[] = [];
  const packages: Inventory['packages'] = [];
  const names = new Set(files.map((f) => f.path));
  const has = (p: string) => names.has(p);

  for (const f of files) {
    const base = f.path.slice(f.path.lastIndexOf('/') + 1);
    const where = f.path;
    if (base === 'package-lock.json' || base === 'npm-shrinkwrap.json')
      addEvidence(packageManagers, 'npm', where);
    else if (base === 'pnpm-lock.yaml' || base === 'pnpm-workspace.yaml')
      addEvidence(packageManagers, 'pnpm', where);
    else if (base === 'yarn.lock' || base === '.yarnrc.yml') addEvidence(packageManagers, 'Yarn', where);
    else if (base === 'bun.lockb' || base === 'bun.lock') addEvidence(packageManagers, 'Bun', where);
    else if (base === 'poetry.lock') addEvidence(packageManagers, 'Poetry', where);
    else if (base === 'uv.lock') addEvidence(packageManagers, 'uv', where);
    else if (base === 'Pipfile' || base === 'Pipfile.lock') addEvidence(packageManagers, 'Pipenv', where);
    else if (/^requirements[\w.-]*\.txt$/.test(base) || base === 'setup.py')
      addEvidence(packageManagers, 'pip', where);
    else if (base === 'Cargo.toml') addEvidence(packageManagers, 'Cargo', where);
    else if (base === 'go.mod') addEvidence(packageManagers, 'Go modules', where);
    else if (base === 'pom.xml') addEvidence(packageManagers, 'Maven', where);
    else if (/^build\.gradle(\.kts)?$/.test(base)) addEvidence(packageManagers, 'Gradle', where);
    else if (/\.(?:cs|fs|vb)proj$|\.sln$/.test(base)) addEvidence(packageManagers, 'NuGet (.NET)', where);
    if (PACKAGE_MANIFESTS.test(f.path) && packages.length < 200) {
      const text = await readSmall(ws, f.path);
      const folder = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
      if (!packages.some((p) => p.folder === folder))
        packages.push({ folder, manifest: f.path, name: text ? packageName(f.path, text) : null });
    }
  }
  if (
    packages.some((p) => p.manifest.endsWith('package.json')) &&
    !packageManagers.some((p) => ['npm', 'pnpm', 'Yarn', 'Bun'].includes(p.name))
  )
    addEvidence(packageManagers, 'npm', 'package.json without a lockfile');

  // Monorepo tooling (root-level evidence).
  const rootPkg = has('package.json') ? await readSmall(ws, 'package.json') : null;
  if (rootPkg && pkgJsonDeps(rootPkg).workspaces) {
    const tool = has('yarn.lock')
      ? 'Yarn workspaces'
      : has('bun.lockb') || has('bun.lock')
        ? 'Bun workspaces'
        : 'npm workspaces';
    addEvidence(monorepoTools, tool, 'package.json "workspaces"');
  }
  if (has('pnpm-workspace.yaml')) addEvidence(monorepoTools, 'pnpm workspaces', 'pnpm-workspace.yaml');
  if (has('turbo.json')) addEvidence(monorepoTools, 'Turborepo', 'turbo.json');
  if (has('nx.json')) addEvidence(monorepoTools, 'Nx', 'nx.json');
  if (has('lerna.json')) addEvidence(monorepoTools, 'Lerna', 'lerna.json');
  if (has('Cargo.toml') && /^\s*\[workspace\]/m.test((await readSmall(ws, 'Cargo.toml')) ?? ''))
    addEvidence(monorepoTools, 'Cargo workspace', 'Cargo.toml [workspace]');
  if (has('go.work')) addEvidence(monorepoTools, 'Go workspace', 'go.work');
  else if (packages.filter((p) => p.manifest.endsWith('go.mod')).length > 1)
    addEvidence(monorepoTools, 'Go multi-module', 'several go.mod files');
  if (has('pom.xml') && /<modules>/.test((await readSmall(ws, 'pom.xml')) ?? ''))
    addEvidence(monorepoTools, 'Maven multi-module', 'pom.xml <modules>');
  for (const s of ['settings.gradle', 'settings.gradle.kts'])
    if (has(s) && /\binclude\b/.test((await readSmall(ws, s)) ?? ''))
      addEvidence(monorepoTools, 'Gradle multi-project', s);
  if (packages.filter((p) => p.manifest.endsWith('pyproject.toml')).length > 1)
    addEvidence(monorepoTools, 'Python monorepo', 'several pyproject.toml files');

  // Frameworks from manifests (bounded).
  let manifestsRead = 0;
  for (const f of files) {
    if (f.cls !== 'manifest' || manifestsRead >= 60) continue;
    manifestsRead++;
    const text = await readSmall(ws, f.path);
    if (!text) continue;
    if (f.path.endsWith('package.json')) {
      const { deps } = pkgJsonDeps(text);
      for (const [dep, name] of JS_FRAMEWORKS)
        if (deps.has(dep)) addEvidence(frameworks, name, `${f.path}: ${dep}`);
      continue;
    }
    for (const t of TEXT_FRAMEWORKS)
      if (t.file.test(f.path) && t.re.test(text)) addEvidence(frameworks, t.name, f.path);
  }

  return {
    files,
    totals: { files: files.length, bytes, directories },
    byClass,
    languages: [...langs.entries()]
      .map(([language, v]) => ({ language, ...v }))
      .sort((a, b) => b.files - a.files || a.language.localeCompare(b.language)),
    packageManagers,
    monorepoTools,
    frameworks,
    packages,
    excluded: [...excluded.entries()].map(([reason, v]) => ({ reason, ...v })),
    truncated,
  };
}
