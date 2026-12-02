import { describe, expect, it } from 'vitest';
import { Workspace } from '@/engine/core/workspace';
import { analyzeRepository, EXECUTABLE_PACKAGE_MANAGERS } from '@/engine/intel/analyze';
import { extractImports } from '@/engine/intel/imports';
import { makeRepo } from '../helpers/fake-world';

async function analyze(files: Record<string, string>) {
  const repo = await makeRepo(files);
  try {
    let t = 0;
    return await analyzeRepository(await Workspace.open(repo.repoDir), {
      deep: true,
      maxFiles: 10_000,
      maxFileBytes: 512 * 1024,
      maxTotalBytes: 64 * 1024 * 1024,
      timeBudgetMs: 1e12,
      now: () => t++,
      executable: EXECUTABLE_PACKAGE_MANAGERS,
      vulns: null,
    });
  } finally {
    await repo.cleanup();
  }
}

describe('extractImports', () => {
  it('uses the TypeScript scanner: imports in comments and strings are ignored', () => {
    const src = [
      "import a from './a';",
      "// import fake from './commented';",
      'const s = "import nope from \'./in-string\'";',
      "export { b } from '../b';",
      "const c = require('./c');",
      "const d = await import('./d');",
    ].join('\n');
    expect(extractImports('TypeScript', 'src/x.ts', src).map((i) => i.spec)).toEqual([
      './a',
      '../b',
      './c',
      './d',
    ]);
  });

  it('parses Python relative and absolute imports, skipping docstrings', () => {
    const src =
      '"""\nimport not_real\n"""\nimport os, json as j\nfrom .models import User\nfrom . import (utils,\n  helpers)\nfrom ..core.db import x\n';
    expect(extractImports('Python', 'pkg/api/views.py', src).map((i) => i.spec)).toEqual([
      'os',
      'json',
      '.models',
      '.:utils',
      '.:helpers',
      '..core.db',
    ]);
  });

  it('parses Go import blocks and Rust modules', () => {
    expect(
      extractImports(
        'Go',
        'main.go',
        'package main\nimport (\n  "fmt"\n  h "example.com/app/handlers"\n)\n',
      ).map((i) => i.spec),
    ).toEqual(['fmt', 'example.com/app/handlers']);
    expect(
      extractImports(
        'Rust',
        'src/main.rs',
        'mod config;\n// mod ghost;\npub mod net;\nuse crate::config::Settings;\n',
      ).map((i) => i.spec),
    ).toEqual(['mod:config', 'mod:net', 'crate:config/Settings']);
  });
});

describe('architecture graph', () => {
  it('resolves internal imports, aliases and cross-package edges; reports cycles and entry points', async () => {
    const r = await analyze({
      'package.json': JSON.stringify({ name: 'web', main: 'src/index.ts', workspaces: ['packages/*'] }),
      'tsconfig.json':
        '{ // comment\n "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] }, } }',
      'packages/shared/package.json': '{"name":"@acme/shared"}',
      'packages/shared/index.ts': 'export const x = 1;',
      'src/index.ts':
        "import { a } from './a';\nimport { util } from '@/lib/util';\nimport { x } from '@acme/shared';\nimport express from 'express';",
      'src/a.ts': "import { b } from './b';\nexport const a = 1;",
      'src/b.ts': "import { a } from './a';\nexport const b = 2;",
      'src/lib/util.ts': 'export const util = 1;',
      'src/a.test.ts': "import { a } from './a';",
    });
    const a = r.intel.architecture!;
    expect(a.cycles).toEqual([['src/a.ts', 'src/b.ts']]);
    expect(a.entryPoints).toContain('src/index.ts');
    expect(a.testLinks).toEqual([{ test: 'src/a.test.ts', sources: ['src/a.ts'] }]);
    expect(a.crossPackage).toEqual([{ from: '(root)', to: 'packages/shared' }]);
    expect(r.graph!.edges.get('src/index.ts')).toEqual(new Set(['src/a.ts', 'src/lib/util.ts']));
    expect(r.intel.findings.filter((f) => f.rule === 'bug/broken-import')).toEqual([]);
    expect(r.intel.findings.some((f) => f.rule === 'architecture/circular-dependency')).toBe(true);
  });

  it('flags relative imports that do not resolve, including letter-case mismatches', async () => {
    const r = await analyze({
      'package.json': '{"name":"x","main":"index.js"}',
      'index.js':
        "const h = require('./lib/Helper');\nconst g = require('./generated/api');\nconst ok = require('./lib/helper');",
      'lib/helper.js': 'module.exports = 1;',
      '.gitignore': 'generated/\n',
    });
    const broken = r.intel.findings.filter((f) => f.rule === 'bug/broken-import');
    expect(broken.map((b) => b.title)).toEqual([
      'Import "./lib/Helper" in index.js does not resolve to a file',
    ]);
    expect(broken[0]).toMatchObject({ severity: 'high', confidence: 'high', line: 1, autoRepairSafe: false });
  });

  it('resolves directory imports through package.json "main" and the repository root (no false positives)', async () => {
    // Shapes seen in request/request (`require('../')` from tests/) and bower (`require('..')`).
    const r = await analyze({
      'package.json': '{"name":"request","main":"index.js"}',
      'index.js': 'module.exports = 1;',
      'tests/test-stream.js': "const request = require('../');",
      'packages/logger/package.json': '{"name":"logger","main":"lib/Logger.js"}',
      'packages/logger/lib/Logger.js': 'module.exports = 2;',
      'packages/logger/test/test.js': "const logger = require('..');\nconst again = require('../');",
      'packages/empty/test/t.js': "const nothing = require('..');",
      'packages/empty/package.json': '{"name":"empty","main":"missing.js"}',
    });
    const broken = r.intel.findings.filter((f) => f.rule === 'bug/broken-import');
    expect(broken.map((b) => b.title)).toEqual([
      'Import ".." in packages/empty/test/t.js does not resolve to a file',
    ]);
  });

  it('finds HTTP routes and data models across frameworks', async () => {
    const r = await analyze({
      'app/api/users/[id]/route.ts': 'export async function GET() {}\nexport async function DELETE() {}',
      'server.js': "app.get('/health', h);\nrouter.post('/login', h);",
      'api.py':
        "@app.get('/items')\ndef items(): ...\n@bp.route('/old', methods=['GET','POST'])\ndef old(): ...",
      'prisma/schema.prisma': 'model User {\n id Int @id\n}\nmodel Post {\n id Int @id\n}',
      'models.py': 'class Order(models.Model):\n    pass',
    });
    const routes = r.intel.architecture!.routes.map((x) => `${x.framework} ${x.method} ${x.path}`);
    expect(routes).toEqual(
      expect.arrayContaining([
        'Next.js GET /api/users/[id]',
        'Next.js DELETE /api/users/[id]',
        'Express-style GET /health',
        'Express-style POST /login',
        'FastAPI GET /items',
        'Flask GET,POST /old',
      ]),
    );
    expect(r.intel.architecture!.models.map((m) => `${m.orm}:${m.name}`).sort()).toEqual([
      'Django:Order',
      'Prisma:Post',
      'Prisma:User',
    ]);
  });

  it('reports coverage honestly when deep analysis reads only part of the repository', async () => {
    const r = await analyze({ 'a.rb': 'puts 1', 'b.js': 'x', 'c.php': '<?php' });
    expect(r.intel.coverage.unsupportedLanguages).toEqual(['PHP', 'Ruby']);
    expect(r.intel.coverage.vulnerabilityCheck).toBe('skipped');
  });
});
