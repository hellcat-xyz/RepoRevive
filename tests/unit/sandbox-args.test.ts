import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isSafeEnvEntry } from '@/engine/core/images';
import type { RunSpec } from '@/engine/core/ports';
import { DockerSandbox } from '@/sandbox/docker-sandbox';

/** The `docker run` argv is the security boundary; these tests pin every restriction the steering requires. */
const sandbox = new DockerSandbox({ jobId: 'job-1', memory: '2g', cpus: '2', pidsLimit: 512 });
const spec = (over: Partial<RunSpec> = {}): RunSpec => ({
  image: 'node:22',
  command: ['npm', 'test'],
  workdir: process.platform === 'win32' ? 'C:\\jobs\\job-1\\repo' : '/jobs/job-1/repo',
  network: 'none',
  timeoutMs: 1000,
  label: 'test',
  ...over,
});

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

describe('DockerSandbox.buildRunArgs', () => {
  it('applies every mandatory restriction', () => {
    const args = sandbox.buildRunArgs(spec(), 'rr-x');
    expect(flag(args, '--cap-drop')).toBe('ALL');
    expect(flag(args, '--security-opt')).toBe('no-new-privileges');
    expect(args).toContain('--read-only');
    expect(flag(args, '--tmpfs')).toMatch(/^\/tmp:/);
    expect(flag(args, '--memory')).toBe('2g');
    expect(flag(args, '--memory-swap')).toBe('2g');
    expect(flag(args, '--cpus')).toBe('2');
    expect(flag(args, '--pids-limit')).toBe('512');
    expect(flag(args, '--ipc')).toBe('none');
    expect(flag(args, '--label')).toBe('reporevive.job=job-1');
    expect(args).toContain('--rm');
    const user = flag(args, '--user')!;
    expect(user).toMatch(/^\d+:\d+$/);
    expect(user.startsWith('0:')).toBe(false);
  });

  it('build and test run without network unless the plan asks for it', () => {
    expect(flag(sandbox.buildRunArgs(spec({ network: 'none' }), 'n'), '--network')).toBe('none');
    expect(flag(sandbox.buildRunArgs(spec({ network: 'bridge', label: 'install' }), 'n'), '--network')).toBe(
      'bridge',
    );
  });

  it('never mounts the Docker socket, the host root or anything but the workspace and cache', () => {
    const args = sandbox.buildRunArgs(spec({ cacheDir: spec().workdir.replace(/repo$/, 'cache') }), 'n');
    const mounts = args.flatMap((a, i) => (args[i - 1] === '-v' ? [a] : []));
    expect(mounts).toHaveLength(2);
    expect(mounts[0]).toMatch(/:\/workspace:rw$/);
    expect(mounts[1]).toMatch(/:\/cache:rw$/);
    for (const forbidden of ['--privileged', '--cap-add', '--pid', '--userns', '--device'])
      expect(args).not.toContain(forbidden);
    expect(args.join(' ')).not.toMatch(/docker\.sock|=host\b|\bhost\b/);
  });

  it('refuses images outside the allow-list and relative workdirs', () => {
    expect(() => sandbox.buildRunArgs(spec({ image: 'evil/image:latest' }), 'n')).toThrow(/image/);
    expect(() => sandbox.buildRunArgs(spec({ image: 'node:22; rm -rf /' }), 'n')).toThrow(/image/);
    expect(() => sandbox.buildRunArgs(spec({ workdir: 'relative/path' }), 'n')).toThrow(/absolute/);
  });

  it('refuses credential-looking env names, whatever the casing', () => {
    for (const key of [
      'DATABASE_URL',
      'LLM_API_KEY',
      'OPENAI_API_KEY',
      'GITHUB_TOKEN',
      'GITHUB_APP_CLIENT_SECRET',
      'TOKEN_ENCRYPTION_KEY',
      'SESSION_SECRET',
      'NPM_TOKEN',
      'aws_secret_access_key',
      'PGPASSWORD',
      'DOCKER_HOST',
    ]) {
      expect(isSafeEnvEntry(key, 'x')).toBe(false);
      expect(() => sandbox.buildRunArgs(spec({ env: { [key]: 'x' } }), 'n')).toThrow(/env/);
    }
    expect(isSafeEnvEntry('CI', 'true')).toBe(true);
    expect(isSafeEnvEntry('NODE_OPTIONS', '--openssl-legacy-provider')).toBe(true);
  });

  it('P: any env the sandbox accepts is passed as a single argv entry, never through a shell', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Z][A-Z0-9_]{0,12}$/),
        fc.string({ maxLength: 40 }).filter((v) => !v.includes('\0')),
        (key, value) => {
          if (!isSafeEnvEntry(key, value)) return;
          const args = sandbox.buildRunArgs(spec({ env: { [key]: value } }), 'n');
          expect(args).toContain(`${key}=${value}`);
          expect(args[0]).toBe('run');
        },
      ),
    );
  });
});
