import { describe, expect, it } from 'vitest';
import {
  envExampleKeys,
  envReferences,
  eolOf,
  scanDockerfile,
  scanSource,
  undocumentedEnvFinding,
} from '@/engine/intel/rules';
import { mask, redactSecrets, scanEnvFile, scanSecrets } from '@/engine/intel/secrets';

// Assembled at runtime so this test file itself does not contain a scannable token.
const AWS = 'AKIA' + 'Q3EGRZ7X4N2LMB5K';
const GH = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';

describe('secret detection', () => {
  it('finds known token formats and never returns the value', () => {
    const text = `const key = "${AWS}";\nconst token = '${GH}';\n`;
    const found = scanSecrets('src/config.js', text);
    expect(found.map((f) => f.rule).sort()).toEqual(['secret/aws-access-key', 'secret/github-token']);
    for (const f of found) {
      expect(JSON.stringify(f)).not.toContain(AWS);
      expect(JSON.stringify(f)).not.toContain(GH);
      expect(f.autoRepairSafe).toBe(false);
    }
    expect(found[0]!.line).toBe(1);
  });

  it('ignores placeholders and low-entropy values; lowers confidence in tests and examples', () => {
    expect(
      scanSecrets('a.js', 'password = "changeme"\napi_key: "your-api-key-here"\nsecret="xxxxxxxxxx"'),
    ).toEqual([]);
    const real = scanSecrets('a.js', 'const client_secret = "q8Zt3pLw9Vb2Xm7Kd4Rf";');
    expect(real).toHaveLength(1);
    expect(real[0]!.confidence).toBe('medium');
    const inTest = scanSecrets('tests/fixtures/keys.js', `x = "${AWS}"`);
    expect(inTest[0]).toMatchObject({ severity: 'medium', confidence: 'medium' });
  });

  it('detects private keys and committed .env files by key name only', () => {
    expect(scanSecrets('id_rsa', '-----BEGIN RSA PRIVATE KEY-----\nabc\n')[0]!.severity).toBe('critical');
    const env = scanEnvFile(
      '.env',
      'DATABASE_URL=postgres://u:p4ssw0rdLong@db/x\nPORT=3000\nSTRIPE_SECRET=sk_live_abc\n',
    );
    expect(env!.evidence).toContain('DATABASE_URL, STRIPE_SECRET');
    expect(env!.evidence).not.toContain('p4ssw0rd');
    expect(scanEnvFile('.env.example', 'API_KEY=real-looking-value-123')).toBeNull();
  });

  it('redacts secrets in arbitrary text such as sandbox logs', () => {
    const line = `npm ERR! token ${GH} rejected; db=postgres://admin:SuperSecret99@host/db`;
    const out = redactSecrets(line);
    expect(out).not.toContain(GH);
    expect(out).not.toContain('SuperSecret99');
    expect(out).toContain('redacted');
    expect(mask('abcdefghijklmnop')).toBe('abcd…[redacted 16 chars]');
  });
});

describe('security and bug rules', () => {
  it('flags dynamic shell commands, SQL concatenation and path traversal in JavaScript', () => {
    const src = [
      "const { exec } = require('child_process');",
      'exec(`git clone ${req.body.url}`);',
      "exec('ls -la');",
      'db.query(`SELECT * FROM users WHERE id = ${req.params.id}`);',
      "db.query('SELECT * FROM users WHERE id = $1', [id]);",
      'res.sendFile(path.join(root, req.params.name));',
      '// eval(userInput) in a comment is ignored',
      'items.forEach(async (i) => { await save(i); });',
    ].join('\n');
    const rules = scanSource('src/server.js', 'JavaScript', src, false).map((f) => `${f.rule}:${f.line}`);
    expect(rules).toEqual([
      'security/command-injection:2',
      'security/sql-injection:4',
      'security/path-traversal:6',
      'bug/async-foreach:8',
    ]);
  });

  it('flags Python shell=True, unsafe yaml/pickle, mutable defaults and bare except, not safe variants', () => {
    const src = [
      'subprocess.run(cmd, shell=True)',
      'subprocess.run(["ls", "-l"])',
      'data = yaml.load(f)',
      'data = yaml.load(f, Loader=yaml.SafeLoader)',
      'obj = pickle.loads(blob)',
      'cursor.execute(f"SELECT * FROM t WHERE id = {uid}")',
      'cursor.execute("SELECT * FROM t WHERE id = %s", (uid,))',
      'def add(x, acc=[]):',
      'try:',
      '    pass',
      'except:',
      '    pass',
      '"""eval(x) inside a docstring"""',
    ].join('\n');
    const rules = scanSource('app.py', 'Python', src, false)
      .map((f) => `${f.rule}:${f.line}`)
      .sort();
    expect(rules).toEqual(
      [
        'security/command-injection:1',
        'security/unsafe-yaml-load:3',
        'security/unsafe-deserialization:5',
        'security/sql-injection:6',
        'bug/mutable-default-argument:8',
        'bug/bare-except:11',
      ].sort(),
    );
  });

  it('does not run security rules on test files', () => {
    expect(scanSource('tests/test_x.py', 'Python', 'subprocess.run(c, shell=True)', true)).toEqual([]);
  });

  it('checks Dockerfile base images: unpinned, latest, end-of-life; build stages are not images', () => {
    const now = new Date('2026-11-27T00:00:00Z');
    const f = scanDockerfile(
      'Dockerfile',
      'FROM node:16 AS build\nFROM build\nFROM python\nFROM nginx:latest\nFROM node:22-alpine\nFROM ubuntu@sha256:abc\n',
      now,
    );
    expect(f.map((x) => `${x.rule}:${x.line}`)).toEqual([
      'configuration/eol-base-image:1',
      'configuration/unpinned-base-image:3',
      'configuration/unpinned-base-image:4',
    ]);
    expect(eolOf('python', '3.10-slim', now)).toMatch(/2026-10-31/);
    expect(eolOf('python', '3.12', now)).toBeNull();
    expect(eolOf('node', '22', now)).toBeNull();
  });

  it('reports env variables read in code but missing from .env.example', () => {
    const used = new Map<string, string>();
    for (const k of envReferences("process.env.API_URL; process.env['STRIPE_KEY']; os.getenv('NODE_ENV')"))
      used.set(k, 'a.js');
    const f = undocumentedEnvFinding(used, envExampleKeys('API_URL=\n# OTHER=1\n'), ['.env.example']);
    expect(f!.evidence).toBe('STRIPE_KEY (a.js)');
    expect(undocumentedEnvFinding(used, new Set(), [])).toBeNull();
  });
});
