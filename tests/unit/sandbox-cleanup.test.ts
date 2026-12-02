import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResurrectionError } from '@/engine/core/errors';
import { DockerSandbox } from '@/sandbox/docker-sandbox';

/**
 * Workspace cleanup without Docker: the cleanup container cannot start (missing docker binary), so these tests
 * exercise the host-side removal and the final "is it really gone" check. The real-container path is covered by
 * tests/integration/sandbox-security.test.ts.
 */
const sandbox = () =>
  new DockerSandbox({
    jobId: 'unit-cleanup',
    memory: '256m',
    cpus: '1',
    pidsLimit: 64,
    dockerBin: 'reporevive-no-such-docker',
  });

const created: string[] = [];
async function tmpDir(prefix: string): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  created.push(d);
  return d;
}

async function exists(p: string): Promise<boolean> {
  return fs.lstat(p).then(
    () => true,
    () => false,
  );
}

/** Best-effort teardown that can undo the restrictive modes a test applied. */
async function forceRemove(p: string): Promise<void> {
  const stack = [p];
  while (stack.length) {
    const d = stack.pop()!;
    const st = await fs.lstat(d).catch(() => null);
    if (!st?.isDirectory()) continue;
    await fs.chmod(d, 0o700).catch(() => undefined);
    for (const e of await fs.readdir(d, { withFileTypes: true }).catch(() => []))
      if (e.isDirectory()) stack.push(path.join(d, e.name));
  }
  await fs.rm(p, { recursive: true, force: true });
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const d of created.splice(0)) await forceRemove(d);
});

describe('DockerSandbox.removeDir (host side)', () => {
  it('removes a tree whose directories have restrictive permissions (500, 000, read-only parents)', async () => {
    const jobDir = await tmpDir('rr-clean-');
    const deep = path.join(jobDir, 'repo', 'deep', 'er');
    await fs.mkdir(deep, { recursive: true });
    await fs.writeFile(path.join(deep, 'f'), 'y');
    await fs.mkdir(path.join(jobDir, 'repo', 'locked', 'inner'), { recursive: true });
    await fs.writeFile(path.join(jobDir, 'repo', 'locked', 'inner', 'g'), 'z');
    await fs.mkdir(path.join(jobDir, 'repo', '.hidden'));
    await fs.writeFile(path.join(jobDir, 'repo', '.hidden', 'h'), 'h');
    await fs.chmod(path.join(jobDir, 'repo', '.hidden'), 0o500);
    await fs.chmod(deep, 0o500);
    await fs.chmod(path.join(jobDir, 'repo', 'locked', 'inner'), 0o000);
    await fs.chmod(path.join(jobDir, 'repo', 'locked'), 0o500);

    await sandbox().removeDir(jobDir);
    expect(await exists(jobDir)).toBe(false);
  });

  it('never follows a symlink out of the workspace', async () => {
    const outside = await tmpDir('rr-outside-');
    const target = path.join(outside, 'keep');
    await fs.mkdir(target);
    await fs.writeFile(path.join(target, 'precious'), 'p');
    await fs.chmod(target, 0o500);
    const before = (await fs.stat(target)).mode;

    const jobDir = await tmpDir('rr-clean-');
    await fs.mkdir(path.join(jobDir, 'repo'));
    await fs.symlink(target, path.join(jobDir, 'repo', 'escape'), 'junction');

    await sandbox().removeDir(jobDir);
    expect(await exists(jobDir)).toBe(false);
    expect(await fs.readFile(path.join(target, 'precious'), 'utf8')).toBe('p');
    expect((await fs.stat(target)).mode).toBe(before);
  });

  it('throws, with both causes, when the workspace is still on disk afterwards', async () => {
    const jobDir = await tmpDir('rr-clean-');
    await fs.writeFile(path.join(jobDir, 'a.txt'), 'x');
    vi.spyOn(fs, 'rm').mockRejectedValue(Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' }));

    const err = await sandbox()
      .removeDir(jobDir)
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(ResurrectionError);
    expect((err as Error).message).toMatch(/Could not remove workspace/);
    expect((err as Error).message).toMatch(/cleanup container exited -1: Failed to start docker/);
    expect((err as Error).message).toMatch(/host removal failed: EBUSY/);
    expect(await exists(jobDir)).toBe(true);
  });

  it('is a no-op for a missing directory and rejects relative paths', async () => {
    const gone = path.join(await tmpDir('rr-clean-'), 'never-created');
    await expect(sandbox().removeDir(gone)).resolves.toBeUndefined();
    await expect(sandbox().removeDir('relative/dir')).rejects.toThrow(/absolute path/);
  });
});
