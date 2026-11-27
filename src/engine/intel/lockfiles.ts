import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import type { Workspace } from '../core/workspace';

/** OSV ecosystem names. */
export type OsvEcosystem = 'npm' | 'PyPI' | 'crates.io' | 'Go' | 'Maven';

export interface InstalledDep {
  ecosystem: OsvEcosystem;
  name: string;
  version: string;
  /** Declared in the project manifest (not only transitively installed). */
  direct: boolean;
  /** Folder of the project ("" = repository root). */
  folder: string;
  /** File the version was read from. */
  source: string;
}

const MAX_DEPS = 3000;
const READ_BYTES = 16 * 1024 * 1024;
const VERSION_RE = /^[0-9][0-9A-Za-z.+_-]*$/;

function okVersion(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 64 && VERSION_RE.test(v);
}

function directNpm(pkg: string | null): Set<string> {
  const out = new Set<string>();
  if (!pkg) return out;
  try {
    const j = JSON.parse(pkg) as Record<string, unknown>;
    for (const k of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      const v = j[k];
      if (v && typeof v === 'object') for (const d of Object.keys(v)) out.add(d);
    }
  } catch {
    /* ignore */
  }
  return out;
}

export function parsePackageLock(
  text: string,
  direct: Set<string>,
  folder: string,
  source: string,
): InstalledDep[] {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return [];
  }
  const out: InstalledDep[] = [];
  const seen = new Set<string>();
  const add = (name: string, version: unknown) => {
    if (!okVersion(version) || !name || seen.has(`${name}@${version}`)) return;
    seen.add(`${name}@${version}`);
    out.push({ ecosystem: 'npm', name, version, direct: direct.has(name), folder, source });
  };
  const packages = j.packages as
    Record<string, { version?: unknown; link?: boolean; name?: string }> | undefined;
  if (packages && typeof packages === 'object') {
    for (const [key, v] of Object.entries(packages)) {
      if (!key || v?.link) continue;
      const i = key.lastIndexOf('node_modules/');
      if (i === -1) continue;
      add(v?.name ?? key.slice(i + 'node_modules/'.length), v?.version);
      if (out.length >= MAX_DEPS) break;
    }
    return out;
  }
  const walk = (deps: unknown, depth: number) => {
    if (!deps || typeof deps !== 'object' || depth > 20) return;
    for (const [name, v] of Object.entries(
      deps as Record<string, { version?: unknown; dependencies?: unknown }>,
    )) {
      add(name, v?.version);
      if (out.length >= MAX_DEPS) return;
      walk(v?.dependencies, depth + 1);
    }
  };
  walk(j.dependencies, 0);
  return out;
}

export function parseYarnLock(
  text: string,
  direct: Set<string>,
  folder: string,
  source: string,
): InstalledDep[] {
  const out: InstalledDep[] = [];
  const seen = new Set<string>();
  let current: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    if (!raw.startsWith(' ')) {
      const first = raw.replace(/:$/, '').split(',')[0]!.trim().replace(/^"|"$/g, '');
      const at = first.lastIndexOf('@');
      current = at > 0 ? first.slice(0, at).replace(/@npm$/, '') : null;
      if (current?.includes('@npm:')) current = current.split('@npm:')[0]!;
      continue;
    }
    const m = /^\s+version:?\s+"?([^"\s]+)"?/.exec(raw);
    if (m && current && okVersion(m[1]) && !seen.has(`${current}@${m[1]}`)) {
      seen.add(`${current}@${m[1]}`);
      out.push({
        ecosystem: 'npm',
        name: current,
        version: m[1]!,
        direct: direct.has(current),
        folder,
        source,
      });
      current = null;
      if (out.length >= MAX_DEPS) break;
    }
  }
  return out;
}

export function parsePnpmLock(
  text: string,
  direct: Set<string>,
  folder: string,
  source: string,
): InstalledDep[] {
  let doc: Record<string, unknown>;
  try {
    doc = parseYaml(text, { maxAliasCount: 100 }) as Record<string, unknown>;
  } catch {
    return [];
  }
  const out: InstalledDep[] = [];
  const pkgs = doc?.packages;
  if (!pkgs || typeof pkgs !== 'object') return out;
  for (const key of Object.keys(pkgs as object)) {
    const k = key.replace(/^\//, '').replace(/\(.*$/, '');
    const at = k.lastIndexOf('@');
    if (at <= 0) continue;
    const name = k.slice(0, at);
    const version = k.slice(at + 1);
    if (!okVersion(version)) continue;
    out.push({ ecosystem: 'npm', name, version, direct: direct.has(name), folder, source });
    if (out.length >= MAX_DEPS) break;
  }
  return out;
}

export function normalizePyName(n: string): string {
  return n.toLowerCase().replace(/[-_.]+/g, '-');
}

function pyDirect(texts: string[]): Set<string> {
  const out = new Set<string>();
  for (const t of texts) {
    for (const m of t.matchAll(
      /(?:^|["'\s,[])([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(?:[=<>~!]=?|;|["',\]]|$)/gm,
    ))
      out.add(normalizePyName(m[1]!));
  }
  return out;
}

export function parseRequirements(text: string, folder: string, source: string): InstalledDep[] {
  const out: InstalledDep[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*==\s*([0-9][^\s;,]*)/.exec(line);
    if (m && okVersion(m[2]))
      out.push({ ecosystem: 'PyPI', name: m[1]!, version: m[2]!, direct: true, folder, source });
  }
  return out;
}

function tomlPackages(text: string): { name: string; version: string; source?: string }[] {
  try {
    const doc = parseToml(text) as { package?: { name?: unknown; version?: unknown; source?: unknown }[] };
    return (doc.package ?? [])
      .filter((p) => typeof p.name === 'string' && okVersion(p.version))
      .map((p) => ({
        name: p.name as string,
        version: p.version as string,
        source: typeof p.source === 'string' ? p.source : undefined,
      }));
  } catch {
    return [];
  }
}

export function parseGoMod(text: string, folder: string, source: string): InstalledDep[] {
  const out: InstalledDep[] = [];
  let block = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^require\s*\($/.test(line)) {
      block = true;
      continue;
    }
    if (block && line === ')') {
      block = false;
      continue;
    }
    const m = block ? /^(\S+)\s+(v\S+)(.*)$/.exec(line) : /^require\s+(\S+)\s+(v\S+)(.*)$/.exec(line);
    if (!m) continue;
    const version = m[2]!.replace(/^v/, '').replace(/\+incompatible$/, '');
    if (!okVersion(version)) continue;
    out.push({
      ecosystem: 'Go',
      name: m[1]!,
      version,
      direct: !/\/\/\s*indirect/.test(m[3]!),
      folder,
      source,
    });
  }
  return out;
}

export function parsePom(text: string, folder: string, source: string): InstalledDep[] {
  const out: InstalledDep[] = [];
  const body = text.replace(/<!--[\s\S]*?-->/g, '');
  for (const m of body.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const g = /<groupId>\s*([^<\s]+)\s*<\/groupId>/.exec(m[1]!)?.[1];
    const a = /<artifactId>\s*([^<\s]+)\s*<\/artifactId>/.exec(m[1]!)?.[1];
    const v = /<version>\s*([^<\s]+)\s*<\/version>/.exec(m[1]!)?.[1];
    if (g && a && okVersion(v) && !g.includes('$'))
      out.push({ ecosystem: 'Maven', name: `${g}:${a}`, version: v, direct: true, folder, source });
  }
  return out;
}

const join = (folder: string, file: string) => (folder ? `${folder}/${file}` : file);

/** Installed versions for the projects in `folders`. Reads only through the workspace. */
export async function installedDependencies(ws: Workspace, folders: string[]): Promise<InstalledDep[]> {
  const out: InstalledDep[] = [];
  const read = (p: string) => ws.read(p, READ_BYTES).catch(() => null);
  for (const folder of folders) {
    const pkg = await read(join(folder, 'package.json'));
    if (pkg !== null) {
      const direct = directNpm(pkg);
      const lock =
        (await read(join(folder, 'package-lock.json'))) ?? (await read(join(folder, 'npm-shrinkwrap.json')));
      if (lock) out.push(...parsePackageLock(lock, direct, folder, join(folder, 'package-lock.json')));
      else {
        const yarn = await read(join(folder, 'yarn.lock'));
        if (yarn) out.push(...parseYarnLock(yarn, direct, folder, join(folder, 'yarn.lock')));
        else {
          const pnpm = await read(join(folder, 'pnpm-lock.yaml'));
          if (pnpm) out.push(...parsePnpmLock(pnpm, direct, folder, join(folder, 'pnpm-lock.yaml')));
        }
      }
    }
    const pyproject = await read(join(folder, 'pyproject.toml'));
    const pipfile = await read(join(folder, 'Pipfile'));
    const pyDirectNames = pyDirect([pyproject ?? '', pipfile ?? '']);
    for (const lockName of ['poetry.lock', 'uv.lock']) {
      const t = await read(join(folder, lockName));
      if (!t) continue;
      for (const p of tomlPackages(t))
        out.push({
          ecosystem: 'PyPI',
          name: p.name,
          version: p.version,
          direct: pyDirectNames.has(normalizePyName(p.name)),
          folder,
          source: join(folder, lockName),
        });
    }
    const pipLock = await read(join(folder, 'Pipfile.lock'));
    if (pipLock) {
      try {
        const j = JSON.parse(pipLock) as Record<string, Record<string, { version?: string }>>;
        for (const section of ['default', 'develop'])
          for (const [name, v] of Object.entries(j[section] ?? {})) {
            const version = v?.version?.replace(/^==/, '');
            if (okVersion(version))
              out.push({
                ecosystem: 'PyPI',
                name,
                version,
                direct: pyDirectNames.has(normalizePyName(name)),
                folder,
                source: join(folder, 'Pipfile.lock'),
              });
          }
      } catch {
        /* ignore */
      }
    }
    for (const e of await ws.list(folder).catch(() => [])) {
      if (e.type === 'file' && /^requirements[\w.-]*\.txt$/.test(e.name)) {
        const t = await read(join(folder, e.name));
        if (t) out.push(...parseRequirements(t, folder, join(folder, e.name)));
      }
    }
    const cargoLock = await read(join(folder, 'Cargo.lock'));
    if (cargoLock) {
      const cargoToml = (await read(join(folder, 'Cargo.toml'))) ?? '';
      for (const p of tomlPackages(cargoLock)) {
        if (!p.source?.startsWith('registry+')) continue;
        const direct = new RegExp(`^\\s*${p.name.replace(/[-_]/g, '[-_]')}\\s*=`, 'm').test(cargoToml);
        out.push({
          ecosystem: 'crates.io',
          name: p.name,
          version: p.version,
          direct,
          folder,
          source: join(folder, 'Cargo.lock'),
        });
      }
    }
    const goMod = await read(join(folder, 'go.mod'));
    if (goMod) out.push(...parseGoMod(goMod, folder, join(folder, 'go.mod')));
    const pom = await read(join(folder, 'pom.xml'));
    if (pom) out.push(...parsePom(pom, folder, join(folder, 'pom.xml')));
    if (out.length >= MAX_DEPS) break;
  }
  // Same package+version reported once per folder.
  const seen = new Set<string>();
  return out
    .filter((d) => {
      const k = `${d.folder}\0${d.ecosystem}\0${d.name}\0${d.version}`;
      return seen.has(k) ? false : (seen.add(k), true);
    })
    .slice(0, MAX_DEPS);
}
