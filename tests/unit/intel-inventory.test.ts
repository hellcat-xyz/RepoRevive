import { describe, expect, it } from 'vitest';
import { Workspace } from '@/engine/core/workspace';
import { GitIgnore } from '@/engine/intel/gitignore';
import { buildInventory, classify } from '@/engine/intel/inventory';
import { makeRepo } from '../helpers/fake-world';

const limits = (maxFiles = 10_000) => ({
  maxFiles,
  maxDepth: 30,
  deadline: Number.MAX_SAFE_INTEGER,
  now: () => 0,
});

async function inventory(files: Record<string, string>, maxFiles?: number) {
  const repo = await makeRepo(files);
  try {
    return await buildInventory(await Workspace.open(repo.repoDir), limits(maxFiles));
  } finally {
    await repo.cleanup();
  }
}

describe('gitignore matcher', () => {
  it('handles basenames, anchors, directories, globs and negation', () => {
    const g = new GitIgnore('# comment\n*.log\n/build-out\ncache/\n**/tmp/**\n!keep.log\ndocs/*.pdf\n');
    expect(g.ignores('a/b/debug.log', false)).toBe(true);
    expect(g.ignores('keep.log', false)).toBe(false);
    expect(g.ignores('build-out', true)).toBe(true);
    expect(g.ignores('src/build-out', true)).toBe(false);
    expect(g.ignores('x/cache', true)).toBe(true);
    expect(g.ignores('x/cache', false)).toBe(false);
    expect(g.ignores('a/tmp/z.txt', false)).toBe(true);
    expect(g.ignores('docs/a.pdf', false)).toBe(true);
    expect(g.ignores('docs/sub/a.pdf', false)).toBe(false);
  });
});

describe('classify', () => {
  it.each([
    ['src/index.ts', 'source', 'TypeScript'],
    ['src/app.test.ts', 'test', 'TypeScript'],
    ['tests/test_api.py', 'test', 'Python'],
    ['package-lock.json', 'lockfile', undefined],
    ['services/api/Cargo.toml', 'manifest', undefined],
    ['App.csproj', 'manifest', undefined],
    ['.github/workflows/ci.yml', 'ci', undefined],
    ['docker/Dockerfile.prod', 'docker', undefined],
    ['.env.production', 'env', undefined],
    ['README.md', 'docs', undefined],
    ['logo.png', 'binary', undefined],
    ['public/app.min.js', 'generated', 'JavaScript'],
  ])('%s -> %s', (p, cls, lang) => {
    const c = classify(p);
    expect(c.cls).toBe(cls);
    expect(c.language).toBe(lang);
  });
});

describe('buildInventory', () => {
  it('skips dependency/build folders and gitignored paths, and reports them as excluded', async () => {
    const inv = await inventory({
      '.gitignore': 'secret-output/\n*.tmp\n',
      'package.json': '{"name":"root","dependencies":{"express":"^4.0.0","react":"^18.0.0"}}',
      'package-lock.json': '{}',
      'src/index.js': 'module.exports = 1;',
      'node_modules/x/index.js': 'x',
      'dist/out.js': 'x',
      'secret-output/a.txt': 'x',
      'notes.tmp': 'x',
    });
    const paths = inv.files.map((f) => f.path);
    expect(paths).toContain('src/index.js');
    expect(
      paths.some(
        (p) => p.startsWith('node_modules') || p.startsWith('dist') || p.startsWith('secret-output'),
      ),
    ).toBe(false);
    expect(paths).not.toContain('notes.tmp');
    const reasons = Object.fromEntries(inv.excluded.map((e) => [e.reason, e.count]));
    expect(reasons['dependency-or-build-dir']).toBe(2);
    expect(reasons.gitignored).toBe(2);
    expect(inv.packageManagers.map((p) => p.name)).toEqual(['npm']);
    expect(inv.frameworks.map((f) => f.name)).toEqual(expect.arrayContaining(['Express', 'React']));
    expect(inv.truncated).toBeNull();
  });

  it('detects monorepo tools and packages across ecosystems', async () => {
    const inv = await inventory({
      'package.json': '{"name":"mono","private":true,"workspaces":["packages/*"]}',
      'turbo.json': '{}',
      'packages/web/package.json': '{"name":"@mono/web","dependencies":{"next":"14.0.0"}}',
      'packages/api/package.json': '{"name":"@mono/api"}',
      'crates/Cargo.toml': '[workspace]\nmembers=["a"]\n',
      'crates/a/Cargo.toml': '[package]\nname = "a"\nversion = "0.1.0"\n',
      'svc/one/go.mod': 'module example.com/one\n',
      'svc/two/go.mod': 'module example.com/two\n',
      'dotnet/App.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>',
      'gradle/build.gradle': 'plugins {}',
    });
    const tools = inv.monorepoTools.map((t) => t.name);
    expect(tools).toEqual(expect.arrayContaining(['npm workspaces', 'Turborepo', 'Go multi-module']));
    const pms = inv.packageManagers.map((p) => p.name);
    expect(pms).toEqual(expect.arrayContaining(['Cargo', 'Go modules', 'NuGet (.NET)', 'Gradle']));
    expect(inv.packages.find((p) => p.folder === 'packages/web')?.name).toBe('@mono/web');
    expect(inv.packages.find((p) => p.folder === 'svc/two')?.name).toBe('example.com/two');
    expect(inv.frameworks.map((f) => f.name)).toEqual(expect.arrayContaining(['Next.js', 'ASP.NET Core']));
  });

  it('stops at the file limit and says so instead of claiming full coverage', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 30; i++) files[`src/f${String(i).padStart(2, '0')}.js`] = 'x';
    const inv = await inventory(files, 10);
    expect(inv.files).toHaveLength(10);
    expect(inv.truncated?.reason).toMatch(/File limit of 10/);
    expect(inv.excluded.find((e) => e.reason === 'limit')?.count).toBe(20);
  });
});
