import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ResurrectionError } from '@/engine/core/errors';
import type { RunSpec } from '@/engine/core/ports';
import { Workspace } from '@/engine/core/workspace';
import { DockerSandbox } from '@/sandbox/docker-sandbox';
import { makeRepo } from '../helpers/fake-world';

/**
 * Opt-in (`npm run test:docker`): hostile repository scripts against real containers. Each script is what a
 * malicious repository could put in `npm test`; the assertions check that the sandbox contains it.
 */
const enabled = process.env.REPOREVIVE_DOCKER_TESTS === '1';

function containersFor(jobId: string): string[] {
  return execFileSync('docker', ['ps', '-a', '-q', '--filter', `label=reporevive.job=${jobId}`])
    .toString()
    .split(/\s+/)
    .filter(Boolean);
}

describe.runIf(enabled)('sandbox security (real containers)', () => {
  const dirs: string[] = [];
  const box = (jobId: string) => new DockerSandbox({ jobId, memory: '256m', cpus: '1', pidsLimit: 64 });
  const spec = (workdir: string, script: string, over: Partial<RunSpec> = {}): RunSpec => ({
    image: 'node:22',
    command: ['sh', '-c', script],
    workdir,
    network: 'none',
    timeoutMs: 60_000,
    label: 'test',
    ...over,
  });
  afterAll(async () => {
    for (const d of dirs) await box('cleanup').removeDir(d);
  });

  it('a hostile script has no capabilities, no privilege escalation, no Docker socket and no host secrets', async () => {
    const repo = await makeRepo({});
    dirs.push(repo.jobDir);
    process.env.LLM_API_KEY = 'sk-must-not-leak-1234567890';
    process.env.GITHUB_TOKEN = 'ghp' + '_MustNotLeak1234567890abcdefABCDEF12';
    try {
      const sb = box('itest-sec-caps');
      await sb.ensureImage('node:22');
      const r = await sb.run(
        spec(
          repo.repoDir,
          [
            'grep -E "^(CapEff|NoNewPrivs)" /proc/self/status',
            'test -e /var/run/docker.sock && echo SOCKET-PRESENT || echo no-socket',
            'env',
            'touch /usr/local/x 2>/dev/null && echo ROOTFS-WRITABLE || echo rootfs-readonly',
            'echo hi > /workspace/ok.txt && echo workspace-writable',
            'cat /etc/shadow >/dev/null 2>&1 && echo SHADOW-READABLE || echo shadow-denied',
          ].join('; '),
        ),
      );
      expect(r.exitCode).toBe(0);
      expect(r.output).toMatch(/CapEff:\s+0000000000000000/);
      expect(r.output).toMatch(/NoNewPrivs:\s+1/);
      expect(r.output).toContain('no-socket');
      expect(r.output).toContain('rootfs-readonly');
      expect(r.output).toContain('workspace-writable');
      expect(r.output).toContain('shadow-denied');
      expect(r.output).not.toContain('sk-must-not-leak');
      expect(r.output).not.toContain('ghp_MustNotLeak');
      expect(r.output).not.toMatch(/^(DATABASE_URL|LLM_API_KEY|GITHUB_TOKEN|SESSION_SECRET)=/m);
    } finally {
      delete process.env.LLM_API_KEY;
      delete process.env.GITHUB_TOKEN;
    }
  }, 300_000);

  it('build/test containers cannot reach the network (DNS or raw TCP)', async () => {
    const repo = await makeRepo({
      'net.js':
        "const s=require('net').connect({host:'1.1.1.1',port:443,timeout:3000});" +
        "s.on('connect',()=>{console.log('TCP-OPEN');process.exit(0)});" +
        "s.on('error',e=>{console.log('tcp-blocked '+e.code);process.exit(0)});" +
        "s.on('timeout',()=>{console.log('tcp-blocked timeout');process.exit(0)});",
    });
    dirs.push(repo.jobDir);
    const r = await box('itest-sec-net').run(
      spec(repo.repoDir, 'getent hosts registry.npmjs.org && echo DNS-OK || echo dns-blocked; node net.js'),
    );
    expect(r.output).toContain('dns-blocked');
    expect(r.output).toContain('tcp-blocked');
    expect(r.output).not.toContain('TCP-OPEN');
  }, 120_000);

  it('a planted symlink to a host file is refused by the host-side Workspace', async () => {
    const repo = await makeRepo({ 'package.json': '{}' });
    dirs.push(repo.jobDir);
    const r = await box('itest-sec-link').run(
      spec(repo.repoDir, 'rm package.json && ln -s /etc/passwd package.json && mkdir -p d && ln -s / d/root'),
    );
    expect(r.exitCode).toBe(0);
    const ws = await Workspace.open(repo.repoDir);
    await expect(ws.read('package.json')).rejects.toThrow(/symlink/);
    await expect(ws.read('d/root/etc/hostname')).rejects.toThrow(/symlink/);
    await expect(ws.applyEdits([{ path: 'package.json', content: 'x' }])).rejects.toThrow(/symlink/);
    expect((await ws.list('d')).map((e) => e.name)).toEqual([]);
  }, 120_000);

  it('leaves no container behind after success, failure, timeout and cancellation', async () => {
    const repo = await makeRepo({});
    dirs.push(repo.jobDir);
    const jobId = 'itest-sec-cleanup';
    const sb = box(jobId);
    expect((await sb.run(spec(repo.repoDir, 'exit 0'))).exitCode).toBe(0);
    expect(containersFor(jobId)).toEqual([]);
    expect((await sb.run(spec(repo.repoDir, 'echo boom; exit 3'))).exitCode).toBe(3);
    expect(containersFor(jobId)).toEqual([]);
    const t = await sb.run(spec(repo.repoDir, 'sleep 120', { timeoutMs: 2_000, label: 'install' }));
    expect(t.timedOut).toBe(true);
    await expect.poll(() => containersFor(jobId), { timeout: 20_000 }).toEqual([]);

    const started = Date.now();
    const running = sb.run(spec(repo.repoDir, 'sleep 300', { timeoutMs: 600_000 })).then(
      () => null,
      (e: unknown) => e,
    );
    await expect.poll(() => containersFor(jobId).length, { timeout: 20_000 }).toBe(1);
    await sb.cancel();
    const err = await running;
    expect(err).toBeInstanceOf(ResurrectionError);
    expect((err as ResurrectionError).code).toBe('CANCELLED');
    expect(Date.now() - started).toBeLessThan(60_000);
    await expect.poll(() => containersFor(jobId), { timeout: 20_000 }).toEqual([]);
    // A cancelled sandbox refuses new work.
    await expect(sb.run(spec(repo.repoDir, 'exit 0'))).rejects.toThrow(/cancelled/);
  }, 300_000);

  it('removeDir deletes sandbox-owned files with a restricted, labelled container', async () => {
    const repo = await makeRepo({ 'a.txt': 'x' });
    const outside = await makeRepo({ 'precious.txt': 'keep' });
    dirs.push(outside.jobDir);
    const sb = box('itest-sec-rm');
    // Restrictive modes a hostile script can leave behind: read-only (500) and no-access (000) directories,
    // nested under read-only parents and in dot-directories, plus a symlink that points out of the workspace.
    const r = await sb.run(
      spec(
        repo.repoDir,
        [
          'mkdir -p deep/er && echo y > deep/er/f && chmod 500 deep/er',
          'mkdir -p locked/inner && echo z > locked/inner/g && chmod 000 locked/inner && chmod 500 locked',
          'mkdir .hidden && echo h > .hidden/h && chmod 500 .hidden',
          'ln -s /etc escape-etc',
        ].join(' && '),
      ),
    );
    expect(r.exitCode).toBe(0);
    await fs.symlink(outside.repoDir, path.join(repo.repoDir, 'escape-host'), 'junction');
    await sb.removeDir(repo.jobDir);
    await expect(fs.access(path.join(repo.jobDir))).rejects.toThrow();
    expect(containersFor('itest-sec-rm')).toEqual([]);
    // The symlinked host directory was neither followed nor emptied.
    expect(await fs.readFile(path.join(outside.repoDir, 'precious.txt'), 'utf8')).toBe('keep');
  }, 120_000);

  it('network preflight: probeTcp reports a reachable bridge service as open and a closed port as not', async () => {
    const sb = box('itest-sec-probe');
    await sb.ensureImage('node:22');
    // A stand-in for a host service (e.g. the database) that a networked install container could reach.
    const listener = execFileSync('docker', [
      'run',
      '-d',
      '--rm',
      '--label',
      'reporevive.job=itest-sec-probe',
      '--network',
      'bridge',
      '--cap-drop',
      'ALL',
      '--user',
      '1000:1000',
      '--entrypoint',
      'node',
      'node:22',
      '-e',
      "require('net').createServer(s => s.end()).listen(4555); setTimeout(() => process.exit(0), 60000)",
    ])
      .toString()
      .trim();
    try {
      const ip = execFileSync('docker', [
        'inspect',
        '-f',
        '{{.NetworkSettings.Networks.bridge.IPAddress}}',
        listener,
      ])
        .toString()
        .trim();
      expect(ip).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
      await new Promise((r) => setTimeout(r, 1500));
      const result = await sb.probeTcp([`${ip}:4555`, `${ip}:4556`, 'reporevive-no-such-host.invalid:80']);
      expect(result).toEqual({
        [`${ip}:4555`]: true,
        [`${ip}:4556`]: false,
        'reporevive-no-such-host.invalid:80': false,
      });
      await expect(sb.probeTcp(['$(id):1'])).rejects.toThrow(/Refusing probe target/);
    } finally {
      execFileSync('docker', ['rm', '-f', listener]);
    }
    expect(containersFor('itest-sec-probe')).toEqual([]);
  }, 120_000);

  it.runIf(process.platform !== 'win32')(
    'a timed-out container is gone when run() returns, even if `docker kill` fails',
    async () => {
      const repo = await makeRepo({});
      dirs.push(repo.jobDir);
      // A docker CLI whose `kill` silently does nothing, as when the daemon refuses or loses the request.
      const wrapper = path.join(repo.jobDir, 'docker-no-kill.sh');
      await fs.writeFile(wrapper, '#!/bin/sh\n[ "$1" = kill ] && exit 0\nexec docker "$@"\n', {
        mode: 0o755,
      });
      const jobId = 'itest-sec-nokill';
      const sb = new DockerSandbox({ jobId, memory: '256m', cpus: '1', pidsLimit: 64, dockerBin: wrapper });
      const r = await sb.run(spec(repo.repoDir, 'sleep 300', { timeoutMs: 2_000, label: 'install' }));
      expect(r.timedOut).toBe(true);
      // No polling: the container must already be gone, so nothing can race the host's workspace access.
      expect(containersFor(jobId)).toEqual([]);
    },
    120_000,
  );

  const foreignUidSupported =
    process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() !== 0;
  it.runIf(foreignUidSupported)(
    'removeDir throws instead of reporting success when the workspace cannot be deleted',
    async () => {
      const repo = await makeRepo({ 'a.txt': 'x' });
      dirs.push(repo.jobDir);
      const sb = box('itest-sec-rm-fail');
      // A directory owned by another uid: neither the sandbox user nor the host user may delete its content.
      const asForeignUser = (script: string) =>
        execFileSync('docker', [
          'run',
          '--rm',
          '--label',
          'reporevive.job=itest-sec-rm-fail',
          '--network',
          'none',
          '--cap-drop',
          'ALL',
          '--security-opt',
          'no-new-privileges',
          '--user',
          '4242:4242',
          '-v',
          `${repo.jobDir}:/t:rw`,
          '--entrypoint',
          '',
          'node:22',
          'sh',
          '-c',
          script,
        ]);
      await fs.chmod(repo.jobDir, 0o777);
      asForeignUser('mkdir /t/foreign && echo f > /t/foreign/f && chmod 755 /t/foreign');

      await expect(sb.removeDir(repo.jobDir)).rejects.toThrow(/Could not remove workspace/);
      expect(await fs.readFile(path.join(repo.jobDir, 'foreign', 'f'), 'utf8')).toBe('f\n');
      expect(containersFor('itest-sec-rm-fail')).toEqual([]);

      asForeignUser('rm -rf /t/foreign');
      await sb.removeDir(repo.jobDir);
      await expect(fs.access(repo.jobDir)).rejects.toThrow();
    },
    120_000,
  );
});
