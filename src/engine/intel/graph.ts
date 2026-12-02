import path from 'node:path';
import type { GitIgnore } from './gitignore';
import { extractImports, stripCComments } from './imports';
import type { Architecture, Inventory, InventoryFile, ModuleSummary } from './types';

const posix = path.posix;

export interface BrokenImport {
  file: string;
  line: number;
  spec: string;
  language: string;
  /** Repository path the import should resolve to (before extension probing). */
  candidate: string;
}

export interface GraphInput {
  inventory: Pick<Inventory, 'files' | 'packages'>;
  /** Contents of analysed text files (bounded by the caller). */
  contents: Map<string, string>;
  gitignore: GitIgnore;
}

export interface GraphResult {
  architecture: Architecture;
  broken: BrokenImport[];
  /** file -> internal files it imports (for LLM neighbours). */
  edges: Map<string, Set<string>>;
  reverse: Map<string, Set<string>>;
  /** file -> import specifier -> resolved repository file (JS/TS only). */
  resolved: Map<string, Map<string, string>>;
  /** Lower-cased path -> actual path, for letter-case repairs. */
  byLowerPath: Map<string, string[]>;
}

const JS_EXTS = [
  '.ts',
  '.tsx',
  '.d.ts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
  '.json',
  '.vue',
  '.svelte',
];
const JS_INDEX = ['index.ts', 'index.tsx', 'index.js', 'index.jsx', 'index.mjs', 'index.cjs'];
const JS_LIKE = new Set(['JavaScript', 'TypeScript', 'Vue', 'Svelte']);

function dirOf(p: string): string {
  const d = posix.dirname(p);
  return d === '.' ? '' : d;
}

function join(dir: string, rel: string): string | null {
  const n = posix.normalize(dir ? `${dir}/${rel}` : rel).replace(/\/$/, '');
  if (n === '..' || n.startsWith('../') || n.startsWith('/')) return null;
  // `tests/../` normalises to `./`: that is the repository root, not a folder named ".".
  return n === '.' || n === '' ? '' : n;
}

function parseJsonc(text: string): unknown {
  try {
    return JSON.parse(stripCComments(text).replace(/,(\s*[}\]])/g, '$1'));
  } catch {
    return null;
  }
}

interface Alias {
  prefix: string;
  suffixWildcard: boolean;
  targets: string[];
}

function tsAliases(folder: string, text: string): Alias[] {
  const j = parseJsonc(text) as {
    compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
  } | null;
  const paths = j?.compilerOptions?.paths;
  if (!paths || typeof paths !== 'object') return [];
  const base = join(folder, j?.compilerOptions?.baseUrl ?? '.') ?? folder;
  const out: Alias[] = [];
  for (const [key, targets] of Object.entries(paths)) {
    if (!Array.isArray(targets)) continue;
    const wildcard = key.endsWith('*');
    out.push({
      prefix: wildcard ? key.slice(0, -1) : key,
      suffixWildcard: wildcard,
      targets: targets
        .filter((t): t is string => typeof t === 'string')
        .map((t) => (wildcard ? t.replace(/\*$/, '') : t))
        .map((t) => join(base, t) ?? '')
        .filter((t) => t !== null),
    });
  }
  return out;
}

/** Tarjan's strongly connected components; returns components with a cycle (size > 1 or self-edge). */
export function findCycles(edges: Map<string, Set<string>>): string[][] {
  let index = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  const nodes = [...edges.keys()].sort();

  for (const start of nodes) {
    if (idx.has(start)) continue;
    // Iterative DFS to avoid deep recursion on large graphs.
    const work: { v: string; it: Iterator<string> }[] = [];
    const visit = (v: string) => {
      idx.set(v, index);
      low.set(v, index);
      index++;
      stack.push(v);
      onStack.add(v);
      work.push({ v, it: [...(edges.get(v) ?? [])].sort()[Symbol.iterator]() });
    };
    visit(start);
    while (work.length) {
      const top = work[work.length - 1]!;
      const n = top.it.next();
      if (!n.done) {
        const w = n.value;
        if (!idx.has(w)) visit(w);
        else if (onStack.has(w)) low.set(top.v, Math.min(low.get(top.v)!, idx.get(w)!));
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1]!.v;
        low.set(parent, Math.min(low.get(parent)!, low.get(top.v)!));
      }
      if (low.get(top.v) === idx.get(top.v)) {
        const comp: string[] = [];
        let w: string;
        do {
          w = stack.pop()!;
          onStack.delete(w);
          comp.push(w);
        } while (w !== top.v);
        if (comp.length > 1 || edges.get(top.v)?.has(top.v)) out.push(comp.sort());
      }
    }
  }
  return out.sort((a, b) => b.length - a.length || a[0]!.localeCompare(b[0]!));
}

const ROUTE_RULES: {
  lang: RegExp;
  re: RegExp;
  framework: string;
  method: (m: RegExpMatchArray) => string;
  path: (m: RegExpMatchArray) => string;
}[] = [
  {
    lang: /JavaScript|TypeScript/,
    re: /\b(?:app|router|server|api|routes?)\.(get|post|put|patch|delete|all)\(\s*['"`](\/[^'"`]*)['"`]/g,
    framework: 'Express-style',
    method: (m) => m[1]!.toUpperCase(),
    path: (m) => m[2]!,
  },
  {
    lang: /Python/,
    re: /@\w+\.route\(\s*['"]([^'"]+)['"](?:[^)]*methods\s*=\s*\[([^\]]+)\])?/g,
    framework: 'Flask',
    method: (m) => (m[2] ? m[2].replace(/['"\s]/g, '') : 'GET'),
    path: (m) => m[1]!,
  },
  {
    lang: /Python/,
    re: /@\w+\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g,
    framework: 'FastAPI',
    method: (m) => m[1]!.toUpperCase(),
    path: (m) => m[2]!,
  },
  {
    lang: /Go/,
    re: /\.(GET|POST|PUT|PATCH|DELETE|HandleFunc|Handle)\(\s*"([^"]+)"/g,
    framework: 'Go HTTP',
    method: (m) => (/^Handle/.test(m[1]!) ? 'ANY' : m[1]!),
    path: (m) => m[2]!,
  },
  {
    lang: /Java|Kotlin/,
    re: /@(Get|Post|Put|Patch|Delete|Request)Mapping\(\s*(?:(?:value|path)\s*=\s*)?"([^"]*)"/g,
    framework: 'Spring',
    method: (m) => (m[1] === 'Request' ? 'ANY' : m[1]!.toUpperCase()),
    path: (m) => m[2]!,
  },
  {
    lang: /C#/,
    re: /\[Http(Get|Post|Put|Patch|Delete)\(\s*"([^"]*)"\s*\)\]/g,
    framework: 'ASP.NET Core',
    method: (m) => m[1]!.toUpperCase(),
    path: (m) => m[2]!,
  },
];

const MODEL_RULES: { file: RegExp; re: RegExp; orm: string }[] = [
  { file: /\.prisma$/, re: /^model\s+(\w+)\s*\{/gm, orm: 'Prisma' },
  {
    file: /\.py$/,
    re: /^class\s+(\w+)\((?:[\w.]*Base|db\.Model|DeclarativeBase)\)\s*:/gm,
    orm: 'SQLAlchemy',
  },
  { file: /\.py$/, re: /^class\s+(\w+)\(models\.Model\)\s*:/gm, orm: 'Django' },
  { file: /\.[jt]sx?$/, re: /@Entity\([^)]*\)\s*(?:export\s+)?class\s+(\w+)/g, orm: 'TypeORM' },
  { file: /\.[jt]sx?$/, re: /mongoose\.model\(\s*['"](\w+)['"]/g, orm: 'Mongoose' },
  { file: /\.[jt]sx?$/, re: /sequelize\.define\(\s*['"](\w+)['"]/g, orm: 'Sequelize' },
  { file: /\.(?:java|kt)$/, re: /@Entity\b[\s\S]{0,200}?class\s+(\w+)/g, orm: 'JPA' },
];

const AUTH_IMPORT_RE =
  /^(?:next-auth|@auth\/|passport|jsonwebtoken|jose|bcrypt|bcryptjs|express-session|iron-session|@clerk\/|flask_login|flask_jwt_extended|django\.contrib\.auth|fastapi\.security|jwt|authlib|org\.springframework\.security|github\.com\/golang-jwt)/;

function lineOf(text: string, index: number): number {
  let n = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

function nextRoute(p: string): { path: string; api: boolean } | null {
  // app router: .../app/<segments>/route.(ts|js)  or  pages/api/<...>.(ts|js)
  let m = /(?:^|\/)app\/(.*?)\/?route\.[cm]?[jt]sx?$/.exec(p);
  if (m) {
    const segs = m[1]!.split('/').filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith('@'));
    return { path: '/' + segs.join('/'), api: true };
  }
  m = /(?:^|\/)pages\/(api\/.*)\.[cm]?[jt]sx?$/.exec(p);
  if (m) return { path: '/' + m[1]!.replace(/\/index$/, ''), api: true };
  return null;
}

function moduleOf(file: string, packages: string[]): string {
  const pkg = packages.find((f) => f !== '' && (file === f || file.startsWith(f + '/')));
  if (pkg) return pkg;
  const segs = file.split('/');
  if (segs.length === 1) return '(root)';
  if (
    ['src', 'lib', 'app', 'packages', 'apps', 'services', 'internal', 'cmd', 'pkg'].includes(segs[0]!) &&
    segs.length > 2
  )
    return `${segs[0]}/${segs[1]}`;
  return segs[0]!;
}

export function buildGraph(input: GraphInput): GraphResult {
  const { inventory, contents, gitignore } = input;
  const all = new Set(inventory.files.map((f) => f.path));
  const byPath = new Map<string, InventoryFile>(inventory.files.map((f) => [f.path, f]));
  const packageFolders = inventory.packages.map((p) => p.folder).sort((a, b) => b.length - a.length);
  const pkgByName = new Map(inventory.packages.filter((p) => p.name).map((p) => [p.name!, p.folder]));
  const nearestPkg = (file: string) =>
    packageFolders.find((f) => f === '' || file === f || file.startsWith(f + '/')) ?? '';

  // tsconfig/jsconfig aliases per folder that has one.
  const aliases = new Map<string, Alias[]>();
  for (const f of inventory.files) {
    const base = posix.basename(f.path);
    if (base !== 'tsconfig.json' && base !== 'jsconfig.json') continue;
    const text = contents.get(f.path);
    if (text)
      aliases.set(dirOf(f.path), [...(aliases.get(dirOf(f.path)) ?? []), ...tsAliases(dirOf(f.path), text)]);
  }
  const aliasFor = (file: string): Alias[] => {
    let d = dirOf(file);
    for (;;) {
      const a = aliases.get(d);
      if (a?.length) return a;
      if (d === '') return [];
      d = dirOf(d);
    }
  };

  // Java/Kotlin: fully qualified name -> file.
  const javaIndex = new Map<string, string>();
  for (const f of inventory.files) {
    if (!/\.(?:java|kt)$/.test(f.path)) continue;
    const m = /(?:^|\/)(?:java|kotlin)\/(.+)\.(?:java|kt)$/.exec(f.path);
    const fq = (m ? m[1]! : f.path.replace(/\.(?:java|kt)$/, '')).replace(/\//g, '.');
    javaIndex.set(fq, f.path);
  }
  // Go: module path per go.mod folder; directory -> go files.
  const goModules: { folder: string; module: string }[] = [];
  for (const f of inventory.files) {
    if (posix.basename(f.path) !== 'go.mod') continue;
    const mod = /^module\s+(\S+)/m.exec(contents.get(f.path) ?? '')?.[1];
    if (mod) goModules.push({ folder: dirOf(f.path), module: mod });
  }
  const goDirs = new Map<string, string[]>();
  for (const f of inventory.files)
    if (f.path.endsWith('.go') && !f.path.endsWith('_test.go')) {
      const d = dirOf(f.path);
      goDirs.set(d, [...(goDirs.get(d) ?? []), f.path]);
    }

  const under = (d: string, f: string) => (d ? `${d}/${f}` : f);
  /** Node-style resolution: file, file + extension, then directory (package.json `main`, then index). */
  const resolveJsPath = (base: string, depth = 0): string | null => {
    if (base) {
      if (all.has(base)) return base;
      const stripped = base.replace(/\.(?:m?js|cjs|jsx)$/, '');
      for (const e of JS_EXTS) if (all.has(stripped + e)) return stripped + e;
      for (const e of JS_EXTS) if (all.has(base + e)) return base + e;
    }
    const manifest = contents.get(under(base, 'package.json'));
    if (manifest && depth === 0) {
      try {
        const main = (JSON.parse(manifest) as { main?: unknown }).main;
        const target = typeof main === 'string' ? join(base, main) : null;
        const hit = target !== null && target !== base ? resolveJsPath(target, 1) : null;
        if (hit) return hit;
      } catch {
        /* invalid package.json is reported elsewhere */
      }
    }
    for (const i of JS_INDEX) if (all.has(under(base, i))) return under(base, i);
    return null;
  };
  /** True when the path or any of its parent directories is gitignored (generated at build time). */
  const ignoredPath = (p: string): boolean => {
    const segs = p.split('/');
    for (let i = 1; i < segs.length; i++)
      if (gitignore.ignores(segs.slice(0, i).join('/'), true)) return true;
    return gitignore.ignores(p, false) || gitignore.ignores(p, true);
  };
  const dirExists = (d: string) => [...all].some((p) => p.startsWith(d + '/'));

  const edges = new Map<string, Set<string>>();
  const reverse = new Map<string, Set<string>>();
  const resolvedSpecs = new Map<string, Map<string, string>>();
  const broken: BrokenImport[] = [];
  const crossPackage = new Set<string>();
  const importsByFile = new Map<string, string[]>();
  let unresolvedExternal = 0;
  let parsedFiles = 0;
  const addEdge = (from: string, to: string) => {
    if (!edges.has(from)) edges.set(from, new Set());
    edges.get(from)!.add(to);
    if (!reverse.has(to)) reverse.set(to, new Set());
    reverse.get(to)!.add(from);
  };

  for (const f of inventory.files) {
    if ((f.cls !== 'source' && f.cls !== 'test') || !f.language) continue;
    const text = contents.get(f.path);
    if (text === undefined) continue;
    const specs = extractImports(f.language, f.path, text);
    if (
      !['JavaScript', 'TypeScript', 'Vue', 'Svelte', 'Python', 'Go', 'Rust', 'Java', 'Kotlin'].includes(
        f.language,
      )
    )
      continue;
    parsedFiles++;
    if (!edges.has(f.path)) edges.set(f.path, new Set());
    importsByFile.set(
      f.path,
      specs.map((s) => s.spec),
    );
    const dir = dirOf(f.path);

    for (const { spec, line } of specs) {
      let target: string | null = null;
      let mustExist = false;
      let candidate: string | null = null;

      if (JS_LIKE.has(f.language)) {
        const clean = spec.split('?')[0]!.split('#')[0]!;
        if (/[*!${}]/.test(clean) || clean === '') continue;
        if (clean.startsWith('./') || clean.startsWith('../') || clean === '.' || clean === '..') {
          candidate = join(dir, clean);
          if (candidate === null) continue;
          target = resolveJsPath(candidate);
          mustExist = true;
        } else {
          const alias = aliasFor(f.path).find((a) =>
            a.suffixWildcard ? clean.startsWith(a.prefix) : clean === a.prefix,
          );
          if (alias) {
            const rest = alias.suffixWildcard ? clean.slice(alias.prefix.length) : '';
            for (const t of alias.targets) {
              const c = join(t, rest);
              if (c !== null && (target = resolveJsPath(c))) break;
              candidate ??= c;
            }
            mustExist = alias.targets.length > 0;
          } else {
            const name = clean.startsWith('@')
              ? clean.split('/').slice(0, 2).join('/')
              : clean.split('/')[0]!;
            const pkgFolder = pkgByName.get(name);
            const own = nearestPkg(f.path);
            if (pkgFolder !== undefined && pkgFolder !== own)
              crossPackage.add(`${own || '(root)'}\0${pkgFolder || '(root)'}`);
            else unresolvedExternal++;
            continue;
          }
        }
      } else if (f.language === 'Python') {
        const m = /^(\.*)(.*)$/.exec(spec)!;
        const dots = m[1]!.length;
        if (dots > 0) {
          let base = dir;
          for (let i = 1; i < dots; i++) base = dirOf(base);
          const rest = m[2]!;
          if (rest.startsWith(':')) {
            const name = rest.slice(1);
            const c = join(base, name);
            if (c !== null)
              target = all.has(`${c}.py`)
                ? `${c}.py`
                : all.has(`${c}/__init__.py`)
                  ? `${c}/__init__.py`
                  : null;
            // `from . import name` may import a name defined in __init__.py; never flag it.
          } else {
            const c = join(base, rest.replace(/\./g, '/'));
            if (c !== null) {
              candidate = c;
              target = all.has(`${c}.py`)
                ? `${c}.py`
                : all.has(`${c}/__init__.py`)
                  ? `${c}/__init__.py`
                  : null;
              mustExist = true;
            }
          }
        } else {
          const rel = spec.replace(/\./g, '/');
          const roots = new Set(['', nearestPkg(f.path), join(nearestPkg(f.path), 'src') ?? '']);
          for (const r of roots) {
            const c = r ? `${r}/${rel}` : rel;
            if (all.has(`${c}.py`)) target = `${c}.py`;
            else if (all.has(`${c}/__init__.py`)) target = `${c}/__init__.py`;
            if (target) break;
          }
          if (!target) unresolvedExternal++;
        }
      } else if (f.language === 'Go') {
        const mod = goModules
          .filter((g) => spec === g.module || spec.startsWith(g.module + '/'))
          .sort((a, b) => b.module.length - a.module.length)[0];
        if (!mod) {
          unresolvedExternal++;
          continue;
        }
        const d = join(mod.folder, spec.slice(mod.module.length).replace(/^\//, ''));
        if (d === null) continue;
        const targets = goDirs.get(d) ?? [];
        for (const t of targets.slice(0, 20)) if (t !== f.path) addEdge(f.path, t);
        if (targets.length === 0 && !ignoredPath(d) && !dirExists(d))
          broken.push({ file: f.path, line, spec, language: f.language, candidate: d });
        continue;
      } else if (f.language === 'Rust') {
        const [kind, rest] = [spec.slice(0, spec.indexOf(':')), spec.slice(spec.indexOf(':') + 1)];
        if (kind === 'mod') {
          const base =
            /(?:^|\/)(?:lib|main|mod)\.rs$/.test(f.path) || /(?:^|\/)src\/bin\/[^/]+\.rs$/.test(f.path)
              ? dir
              : f.path.replace(/\.rs$/, '');
          const a = join(base, `${rest}.rs`);
          const b = join(base, `${rest}/mod.rs`);
          target = a && all.has(a) ? a : b && all.has(b) ? b : null;
          candidate = a;
          mustExist = !text.includes('#[path');
        } else if (kind === 'crate') {
          const pkg = nearestPkg(f.path);
          const first = rest.split('/')[0]!;
          for (const c of [join(pkg, `src/${first}.rs`), join(pkg, `src/${first}/mod.rs`)])
            if (c && all.has(c)) {
              target = c;
              break;
            }
        }
      } else if (f.language === 'Java' || f.language === 'Kotlin') {
        target = javaIndex.get(spec) ?? null;
        if (!target) unresolvedExternal++;
      }

      if (target) {
        if (target !== f.path) addEdge(f.path, target);
        if (JS_LIKE.has(f.language)) {
          if (!resolvedSpecs.has(f.path)) resolvedSpecs.set(f.path, new Map());
          resolvedSpecs.get(f.path)!.set(spec, target);
        }
      } else if (mustExist && candidate !== null && !ignoredPath(candidate)) {
        // Only report when no file with that stem exists in any form (assets like .css included).
        broken.push({ file: f.path, line, spec, language: f.language, candidate });
      }
    }
  }

  // Entry points.
  const entry = new Set<string>();
  for (const f of inventory.files) {
    const p = f.path;
    const base = posix.basename(p);
    const text = contents.get(p);
    if (
      /(?:^|\/)app\/(?:.*\/)?(?:page|layout|route|loading|error|not-found|template)\.[cm]?[jt]sx?$/.test(p) ||
      /(?:^|\/)pages\/.+\.[cm]?[jt]sx?$/.test(p) ||
      /(?:^|\/)middleware\.[jt]s$/.test(p)
    )
      entry.add(p);
    else if (/^(?:__main__|manage|main|app|wsgi|asgi)\.py$/.test(base)) entry.add(p);
    else if (base === 'main.go' && text && /^\s*package\s+main\b/m.test(text)) entry.add(p);
    else if (
      /(?:^|\/)src\/(?:main|lib)\.rs$/.test(p) ||
      /(?:^|\/)src\/bin\/[^/]+\.rs$/.test(p) ||
      base === 'build.rs'
    )
      entry.add(p);
    else if (
      /\.(?:java|kt)$/.test(p) &&
      text &&
      /public\s+static\s+void\s+main\s*\(|@SpringBootApplication/.test(text)
    )
      entry.add(p);
    else if (/^(?:index|main|server|app|cli)\.[cm]?[jt]sx?$/.test(base)) {
      const d = dirOf(p);
      if (packageFolders.includes(d) || packageFolders.some((pf) => d === (pf ? `${pf}/src` : 'src')))
        entry.add(p);
    }
    if (base === 'package.json' && text) {
      try {
        const j = JSON.parse(text) as Record<string, unknown>;
        const d = dirOf(p);
        const refs: unknown[] = [
          j.main,
          j.module,
          j.browser,
          typeof j.bin === 'string'
            ? j.bin
            : j.bin && typeof j.bin === 'object'
              ? Object.values(j.bin)
              : null,
          j.exports && typeof j.exports === 'object'
            ? JSON.stringify(j.exports)
                .match(/"\.\/[^"]+"/g)
                ?.map((s) => s.slice(1, -1))
            : j.exports,
        ];
        for (const r of refs.flat()) {
          if (typeof r !== 'string') continue;
          const c = join(d, r);
          const resolved = c !== null ? resolveJsPath(c) : null;
          if (resolved) entry.add(resolved);
        }
      } catch {
        /* invalid package.json is reported elsewhere */
      }
    }
  }

  // Reachability for unreferenced JS/TS files (only when entry points are known).
  const tests = inventory.files.filter((f) => f.cls === 'test').map((f) => f.path);
  const unreferenced: string[] = [];
  if (entry.size > 0) {
    const seen = new Set<string>();
    const queue = [...entry, ...tests];
    while (queue.length) {
      const v = queue.pop()!;
      if (seen.has(v)) continue;
      seen.add(v);
      for (const w of edges.get(v) ?? []) queue.push(w);
    }
    for (const f of inventory.files) {
      if (f.cls !== 'source' || !f.language || !JS_LIKE.has(f.language) || seen.has(f.path)) continue;
      if (!contents.has(f.path)) continue;
      if (
        /\.d\.ts$|(?:^|\/)[\w.-]*\.config\.[cm]?[jt]s$|(?:^|\/)(?:scripts?|bin|examples?|tools?|docs?|public|static|fixtures?)\//.test(
          f.path,
        )
      )
        continue;
      unreferenced.push(f.path);
      if (unreferenced.length >= 50) break;
    }
  }

  // Routes and models.
  const routes: Architecture['routes'] = [];
  const models: Architecture['models'] = [];
  const authFiles: string[] = [];
  for (const f of inventory.files) {
    const text = contents.get(f.path);
    if (text === undefined) continue;
    const nr = nextRoute(f.path);
    if (nr && routes.length < 300) {
      const methods = [
        ...text.matchAll(
          /export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g,
        ),
      ].map((m) => m[1]!);
      for (const method of methods.length ? methods : ['ANY'])
        routes.push({ method, path: nr.path, file: f.path, line: 1, framework: 'Next.js' });
    } else if (f.language) {
      for (const rule of ROUTE_RULES) {
        if (!rule.lang.test(f.language)) continue;
        for (const m of text.matchAll(rule.re)) {
          if (routes.length >= 300) break;
          routes.push({
            method: rule.method(m),
            path: rule.path(m),
            file: f.path,
            line: lineOf(text, m.index!),
            framework: rule.framework,
          });
        }
      }
    }
    for (const rule of MODEL_RULES) {
      if (!rule.file.test(f.path)) continue;
      for (const m of text.matchAll(rule.re)) {
        if (models.length >= 300) break;
        models.push({ name: m[1]!, file: f.path, line: lineOf(text, m.index!), orm: rule.orm });
      }
    }
    const imps = importsByFile.get(f.path) ?? [];
    if (
      authFiles.length < 50 &&
      f.cls === 'source' &&
      (imps.some((s) => AUTH_IMPORT_RE.test(s)) ||
        /(?:^|\/)(?:auth|authentication|authorization|login|session)(?:[./-]|$)/i.test(f.path))
    )
      authFiles.push(f.path);
  }

  // Modules.
  const moduleFiles = new Map<
    string,
    { files: number; langs: Set<string>; tests: number; routes: number; models: number; components: number }
  >();
  for (const f of inventory.files) {
    if ((f.cls !== 'source' && f.cls !== 'test') || !f.language) continue;
    const m = moduleOf(f.path, packageFolders);
    const s = moduleFiles.get(m) ?? {
      files: 0,
      langs: new Set<string>(),
      tests: 0,
      routes: 0,
      models: 0,
      components: 0,
    };
    s.files++;
    s.langs.add(f.language);
    if (f.cls === 'test') s.tests++;
    if (/(?:^|\/)components?\//.test(f.path)) s.components++;
    moduleFiles.set(m, s);
  }
  for (const r of routes) {
    const s = moduleFiles.get(moduleOf(r.file, packageFolders));
    if (s) s.routes++;
  }
  for (const r of models) {
    const s = moduleFiles.get(moduleOf(r.file, packageFolders));
    if (s) s.models++;
  }
  const moduleDeps = new Map<string, Set<string>>();
  let edgeCount = 0;
  for (const [from, tos] of edges) {
    for (const to of tos) {
      edgeCount++;
      const a = moduleOf(from, packageFolders);
      const b = moduleOf(to, packageFolders);
      if (a !== b) {
        if (!moduleDeps.has(a)) moduleDeps.set(a, new Set());
        moduleDeps.get(a)!.add(b);
      }
    }
  }
  const modules: ModuleSummary[] = [...moduleFiles.entries()]
    .map(([name, s]) => {
      const roles: string[] = [];
      if (s.routes) roles.push(`${s.routes} HTTP route(s)`);
      if (s.models) roles.push(`${s.models} data model(s)`);
      if (s.components) roles.push(`${s.components} UI component file(s)`);
      if (s.tests === s.files) roles.push('tests');
      else if (s.tests) roles.push(`${s.tests} test file(s)`);
      return {
        name,
        files: s.files,
        languages: [...s.langs].sort(),
        role: roles.length ? roles.join(', ') : 'source',
        dependsOn: [...(moduleDeps.get(name) ?? [])].sort(),
      };
    })
    .sort((a, b) => b.files - a.files || a.name.localeCompare(b.name))
    .slice(0, 60);

  const testLinks: Architecture['testLinks'] = [];
  for (const t of tests) {
    const srcs = [...(edges.get(t) ?? [])].filter((x) => byPath.get(x)?.cls === 'source');
    if (srcs.length) testLinks.push({ test: t, sources: srcs.sort().slice(0, 10) });
    if (testLinks.length >= 200) break;
  }

  const hubs = [...reverse.entries()]
    .map(([file, s]) => ({ file, importedBy: s.size }))
    .filter((h) => h.importedBy > 1)
    .sort((a, b) => b.importedBy - a.importedBy || a.file.localeCompare(b.file))
    .slice(0, 10);

  return {
    architecture: {
      nodes: edges.size,
      edges: edgeCount,
      unresolvedExternal,
      modules,
      cycles: findCycles(edges)
        .slice(0, 20)
        .map((c) => c.slice(0, 12)),
      entryPoints: [...entry].sort().slice(0, 100),
      hubs,
      routes,
      models,
      authFiles,
      testLinks,
      unreferenced,
      crossPackage: [...crossPackage].map((s) => {
        const [from, to] = s.split('\0');
        return { from: from!, to: to! };
      }),
      parsedFiles,
    },
    broken,
    edges,
    reverse,
    resolved: resolvedSpecs,
    byLowerPath: lowerIndex(inventory.files.map((f) => f.path)),
  };
}

function lowerIndex(paths: string[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const p of paths) {
    const k = p.toLowerCase();
    m.set(k, [...(m.get(k) ?? []), p]);
  }
  return m;
}

const CASE_PROBES = ['', ...JS_EXTS, ...JS_INDEX.map((i) => `/${i}`)];

/**
 * A letter-case-only fix for a broken relative JS/TS import: the corrected specifier when exactly one existing
 * file matches the import ignoring case (with the usual extension/index probing), else null.
 */
export function caseOnlyImportFix(
  b: Pick<BrokenImport, 'file' | 'spec' | 'candidate' | 'language'>,
  byLowerPath: Map<string, string[]>,
): string | null {
  if (!JS_LIKE.has(b.language) || !(b.spec.startsWith('./') || b.spec.startsWith('../'))) return null;
  const matches = new Set<string>();
  for (const probe of CASE_PROBES)
    for (const p of byLowerPath.get((b.candidate + probe).toLowerCase()) ?? []) matches.add(`${p}\0${probe}`);
  if (matches.size !== 1) return null;
  const [actual, probe] = [...matches][0]!.split('\0') as [string, string];
  const base = probe ? actual.slice(0, actual.length - probe.length) : actual;
  let rel = posix.relative(dirOf(b.file) || '.', base);
  if (!rel.startsWith('.')) rel = `./${rel}`;
  // Keep the author's form: a trailing slash or extension the import did not use is not added.
  return rel === b.spec ? null : rel;
}
