import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ResurrectionError } from '@/engine/core/errors';
import { cacheEnvFor, imageFamily, isAllowedImage, isSafeEnvEntry } from '@/engine/core/images';
import type { OutputListener, RunResult, RunSpec, Sandbox } from '@/engine/core/ports';
import { isValidTarget } from './network-exposure';

export interface DockerSandboxOptions {
  jobId: string;
  memory: string;
  cpus: string;
  pidsLimit: number;
  dockerBin?: string;
  /** Max bytes of output kept for diagnosis. */
  maxOutputBytes?: number;
}

/** Ring buffer of the last N bytes of output. */
class OutputTail {
  private chunks: string[] = [];
  private size = 0;
  constructor(private readonly max: number) {}
  push(s: string) {
    this.chunks.push(s);
    this.size += s.length;
    while (this.size > this.max && this.chunks.length > 1) this.size -= this.chunks.shift()!.length;
  }
  toString() {
    const all = this.chunks.join('');
    return all.length > this.max ? all.slice(all.length - this.max) : all;
  }
}

/** Image for the workspace cleanup container; checked against the same allow-list as every other image. */
const CLEANUP_IMAGE = 'node:22';
const CLEANUP_TIMEOUT_MS = 5 * 60_000;
/**
 * Fixed script, no interpolation. Restores u+rwx on directories (the owner may always chmod its own files) so
 * restrictive modes such as `chmod 500` or `000` cannot block deletion, then removes the content. `find` never
 * follows symlinks by default and `-xdev` keeps it on the mount. The exit status is rm's, so failures surface.
 */
const CLEANUP_SCRIPT =
  'chmod u+rwx /target 2>/dev/null; ' +
  'find /target -xdev -mindepth 1 -type d ! -perm -u=rwx -exec chmod u+rwx {} \\; 2>/dev/null; ' +
  'rm -rf -- /target/* /target/.[!.]* /target/..?*';

/**
 * Fixed TCP probe (targets arrive as argv). Prints one `RRPROBE {json}` line mapping each target to whether a
 * connection was accepted within 3 s. DNS failures, refusals and timeouts count as not reachable.
 */
const PROBE_SCRIPT = [
  "const net = require('net');",
  'const targets = process.argv.slice(1);',
  'const out = {};',
  'let left = targets.length;',
  "const done = () => { if (--left <= 0) { console.log('RRPROBE ' + JSON.stringify(out)); process.exit(0); } };",
  'if (!left) { left = 1; done(); }',
  'for (const t of targets) {',
  "  const i = t.lastIndexOf(':');",
  '  const s = net.connect({ host: t.slice(0, i), port: Number(t.slice(i + 1)), timeout: 3000 });',
  '  let settled = false;',
  '  const end = (open) => { if (settled) return; settled = true; out[t] = open; s.destroy(); done(); };',
  "  s.on('connect', () => end(true));",
  "  s.on('error', () => end(false));",
  "  s.on('timeout', () => end(false));",
  '}',
].join('\n');

/** True if the path exists (without following a final symlink). Errors other than ENOENT are rethrown. */
async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

/**
 * Give the owner rwx on every directory under `root` so `fs.rm` can delete their entries. Uses lstat and never
 * follows symlinks, so a planted link cannot redirect a chmod outside the workspace. Per-entry failures are left
 * for the final existence check to report.
 */
async function makeTreeWritable(root: string): Promise<void> {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    let st;
    try {
      st = await fs.lstat(dir);
    } catch {
      continue;
    }
    if (!st.isDirectory()) continue;
    if ((st.mode & 0o700) !== 0o700) await fs.chmod(dir, (st.mode & 0o7777) | 0o700).catch(() => undefined);
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) if (e.isDirectory()) stack.push(path.join(dir, e.name));
  }
}

function hostUser(): string {
  // On Linux, match the host uid so the worker can edit files the container created.
  if (process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() !== 0) {
    return `${process.getuid()}:${process.getgid?.() ?? process.getuid()}`;
  }
  return '1000:1000'; // the `node` user in official images
}

/**
 * Runs each command in a fresh, locked-down container:
 * no capabilities, no privilege escalation, read-only root fs, non-root user, resource limits,
 * network only when requested, workspace bind-mounted at /workspace.
 */
export class DockerSandbox implements Sandbox {
  private readonly docker: string;
  private readonly pulled = new Set<string>();
  private counter = 0;
  /** Names of containers started by `run` that have not exited yet. */
  private readonly active = new Set<string>();
  private cancelled = false;

  constructor(private readonly opts: DockerSandboxOptions) {
    this.docker = opts.dockerBin ?? 'docker';
  }

  /**
   * Stop this job's sandbox work now: kill every running container and make further `run` calls fail with
   * CANCELLED. A command interrupted this way never produces a result, so the pipeline cannot mistake a
   * cancelled verification for a failed one (and record a fix as reverted).
   */
  async cancel(): Promise<void> {
    this.cancelled = true;
    await Promise.all([...this.active].map((name) => this.exec(['kill', name]).catch(() => undefined)));
    await this.reap().catch(() => undefined);
  }

  get isCancelled(): boolean {
    return this.cancelled;
  }

  static async assertAvailable(dockerBin = 'docker'): Promise<void> {
    const code = await new Promise<number>((resolve) => {
      const p = spawn(dockerBin, ['version', '--format', '{{.Server.Version}}'], { stdio: 'ignore' });
      p.on('error', () => resolve(-1));
      p.on('close', (c) => resolve(c ?? -1));
    });
    if (code !== 0) {
      throw new ResurrectionError(
        'DOCKER_UNAVAILABLE',
        'Docker is not available to the worker. Start Docker and try again.',
      );
    }
  }

  private exec(args: string[], onLine?: OutputListener, timeoutMs?: number, onTimeout?: () => void) {
    return new Promise<{ code: number; output: string; timedOut: boolean }>((resolve, reject) => {
      const tail = new OutputTail(this.opts.maxOutputBytes ?? 256 * 1024);
      const child = spawn(this.docker, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let timedOut = false;
      const timer = timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            onTimeout?.();
            setTimeout(() => child.kill('SIGKILL'), 10_000).unref();
          }, timeoutMs)
        : null;
      const wire = (stream: NodeJS.ReadableStream, name: 'stdout' | 'stderr') => {
        let buf = '';
        stream.setEncoding('utf8');
        stream.on('data', (chunk: string) => {
          tail.push(chunk);
          if (!onLine) return;
          buf += chunk;
          const parts = buf.split(/\r?\n|\r/);
          buf = parts.pop() ?? '';
          for (const line of parts) if (line.trim()) onLine(line, name);
          if (buf.length > 8192) {
            onLine(buf, name);
            buf = '';
          }
        });
        stream.on('end', () => {
          if (onLine && buf.trim()) onLine(buf, name);
        });
      };
      wire(child.stdout!, 'stdout');
      wire(child.stderr!, 'stderr');
      child.on('error', (err) => {
        if (timer) clearTimeout(timer);
        reject(new ResurrectionError('DOCKER_UNAVAILABLE', `Failed to start docker: ${err.message}`, err));
      });
      child.on('close', (code) => {
        if (timer) clearTimeout(timer);
        resolve({ code: code ?? -1, output: tail.toString(), timedOut });
      });
    });
  }

  async ensureImage(image: string, onLine?: OutputListener): Promise<void> {
    if (!isAllowedImage(image)) throw new ResurrectionError('INTERNAL', `Refusing unexpected image ${image}`);
    if (this.pulled.has(image)) return;
    const inspect = await this.exec(['image', 'inspect', '--format', '{{.Id}}', image]);
    if (inspect.code !== 0) {
      onLine?.(`Pulling ${image}…`, 'stdout');
      const pull = await this.exec(['pull', '--quiet', image], onLine, 15 * 60_000);
      if (pull.code !== 0)
        throw new ResurrectionError('NETWORK_ERROR', `Could not pull ${image}: ${pull.output.slice(-300)}`);
    }
    this.pulled.add(image);
  }

  buildRunArgs(spec: RunSpec, name: string): string[] {
    if (!isAllowedImage(spec.image))
      throw new ResurrectionError('INTERNAL', `Refusing unexpected image ${spec.image}`);
    if (!path.isAbsolute(spec.workdir))
      throw new ResurrectionError('INTERNAL', 'Sandbox workdir must be absolute');
    const args = [
      'run',
      '--rm',
      '--name',
      name,
      '--label',
      `reporevive.job=${this.opts.jobId}`,
      '--user',
      hostUser(),
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--read-only',
      '--tmpfs',
      '/tmp:rw,exec,nosuid,size=1g',
      '--memory',
      this.opts.memory,
      '--memory-swap',
      this.opts.memory,
      '--cpus',
      this.opts.cpus,
      '--pids-limit',
      String(this.opts.pidsLimit),
      '--network',
      spec.network,
      '--ipc',
      'none',
      '-v',
      `${spec.workdir}:/workspace:rw`,
      '-w',
      '/workspace',
      '-e',
      'HOME=/tmp',
    ];
    if (spec.cacheDir) {
      args.push('-v', `${spec.cacheDir}:/cache:rw`);
      for (const [k, v] of Object.entries(cacheEnvFor(imageFamily(spec.image)!)))
        args.push('-e', `${k}=${v}`);
    }
    for (const [k, v] of Object.entries(spec.env ?? {})) {
      if (!isSafeEnvEntry(k, v)) throw new ResurrectionError('INTERNAL', `Refusing env key ${k}`);
      args.push('-e', `${k}=${v}`);
    }
    args.push('--entrypoint', '', spec.image, ...spec.command);
    return args;
  }

  async run(spec: RunSpec, onLine?: OutputListener): Promise<RunResult> {
    if (this.cancelled) throw new ResurrectionError('CANCELLED', 'The resurrection was cancelled.');
    const name = `rr-${this.opts.jobId.slice(0, 24)}-${spec.label.replace(/[^a-z0-9-]/gi, '')}-${++this.counter}-${randomBytes(3).toString('hex')}`;
    const started = Date.now();
    this.active.add(name);
    let res: Awaited<ReturnType<DockerSandbox['exec']>>;
    try {
      res = await this.exec(this.buildRunArgs(spec, name), onLine, spec.timeoutMs, () => {
        onLine?.(
          `⏱ ${spec.label} exceeded ${Math.round(spec.timeoutMs / 1000)}s; killing container`,
          'stderr',
        );
        spawn(this.docker, ['kill', name], { stdio: 'ignore' }).on('error', () => undefined);
      });
    } finally {
      this.active.delete(name);
    }
    // A timed-out container must be gone before the host touches the workspace again: if `docker kill` failed,
    // the CLI is SIGKILLed after a grace period but the container keeps running and could swap files for
    // symlinks between the host's checks and its reads/writes. `rm -f` stops and removes it synchronously.
    if (res.timedOut) await this.ensureGone(name);
    if (this.cancelled) throw new ResurrectionError('CANCELLED', 'The resurrection was cancelled.');
    return {
      exitCode: res.timedOut ? 124 : res.code,
      timedOut: res.timedOut,
      durationMs: Date.now() - started,
      output: res.output,
    };
  }

  async removeDir(hostDir: string): Promise<void> {
    if (!path.isAbsolute(hostDir))
      throw new ResurrectionError('INTERNAL', 'removeDir needs an absolute path');
    if (!(await pathExists(hostDir))) return;
    if (!isAllowedImage(CLEANUP_IMAGE))
      throw new ResurrectionError('INTERNAL', `Refusing unexpected image ${CLEANUP_IMAGE}`);
    // Files may belong to the sandbox uid; delete them from inside a container first. It mounts repository
    // content, so it gets the same restrictions as every other sandbox container (security steering).
    const name = `rr-${this.opts.jobId.slice(0, 24)}-cleanup-${randomBytes(3).toString('hex')}`;
    const container = await this.exec(
      [
        'run',
        '--rm',
        '--name',
        name,
        '--label',
        `reporevive.job=${this.opts.jobId}`,
        '--network',
        'none',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--read-only',
        '--tmpfs',
        '/tmp:rw,nosuid,size=64m',
        '--memory',
        '256m',
        '--cpus',
        '1',
        '--pids-limit',
        '64',
        '--ipc',
        'none',
        '--user',
        hostUser(),
        '--entrypoint',
        '',
        '-v',
        `${hostDir}:/target:rw`,
        CLEANUP_IMAGE,
        'sh',
        '-c',
        CLEANUP_SCRIPT,
      ],
      undefined,
      CLEANUP_TIMEOUT_MS,
      () => spawn(this.docker, ['kill', name], { stdio: 'ignore' }).on('error', () => undefined),
    ).catch((err: unknown) => ({
      code: -1,
      output: err instanceof Error ? err.message : String(err),
      timedOut: false,
    }));
    // Whatever the container managed, finish on the host: make directories writable (never following symlinks)
    // and remove the tree. Files the host cannot touch are reported below instead of being ignored.
    let hostError: unknown = null;
    try {
      await makeTreeWritable(hostDir);
      await fs.rm(hostDir, { recursive: true, force: true, maxRetries: 3 });
    } catch (err) {
      hostError = err;
    }
    if (await pathExists(hostDir)) {
      const reasons = [
        container.code !== 0
          ? `cleanup container ${container.timedOut ? 'timed out' : `exited ${container.code}`}: ${container.output.trim().slice(-300)}`
          : null,
        hostError
          ? `host removal failed: ${hostError instanceof Error ? hostError.message : String(hostError)}`
          : null,
      ].filter(Boolean);
      throw new ResurrectionError(
        'INTERNAL',
        `Could not remove workspace ${hostDir}${reasons.length ? ` (${reasons.join('; ')})` : ''}`,
      );
    }
  }

  /**
   * TCP-connect to each `host:port` from a sandbox container on the bridge network (the network clone and install
   * use) and report which ones answered. Used by the worker's exposure preflight; the script is fixed and the
   * targets are validated argv, never interpolated into a shell.
   */
  async probeTcp(targets: string[], timeoutMs = 60_000): Promise<Record<string, boolean>> {
    for (const t of targets)
      if (!isValidTarget(t)) throw new ResurrectionError('INTERNAL', `Refusing probe target ${t}`);
    if (!isAllowedImage(CLEANUP_IMAGE))
      throw new ResurrectionError('INTERNAL', `Refusing unexpected image ${CLEANUP_IMAGE}`);
    await this.ensureImage(CLEANUP_IMAGE);
    const name = `rr-${this.opts.jobId.slice(0, 24)}-probe-${randomBytes(3).toString('hex')}`;
    const res = await this.exec(
      [
        'run',
        '--rm',
        '--name',
        name,
        '--label',
        `reporevive.job=${this.opts.jobId}`,
        '--network',
        'bridge',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--read-only',
        '--memory',
        '128m',
        '--cpus',
        '0.5',
        '--pids-limit',
        '32',
        '--ipc',
        'none',
        '--user',
        hostUser(),
        '--entrypoint',
        '',
        CLEANUP_IMAGE,
        'node',
        '-e',
        PROBE_SCRIPT,
        ...targets,
      ],
      undefined,
      timeoutMs,
      () => spawn(this.docker, ['kill', name], { stdio: 'ignore' }).on('error', () => undefined),
    );
    const line = res.output
      .split(/\r?\n/)
      .reverse()
      .find((l) => l.startsWith('RRPROBE '));
    if (res.code !== 0 || !line)
      throw new ResurrectionError(
        'INTERNAL',
        `Network preflight failed (exit ${res.code}${res.timedOut ? ', timed out' : ''}): ${res.output.trim().slice(-300)}`,
      );
    const parsed = JSON.parse(line.slice('RRPROBE '.length)) as Record<string, unknown>;
    return Object.fromEntries(targets.map((t) => [t, parsed[t] === true]));
  }

  /** Force-remove a container and fail loudly if it may still be running. */
  private async ensureGone(name: string): Promise<void> {
    const rm = await this.exec(['rm', '-f', name], undefined, 60_000);
    if (rm.code === 0 || /No such container/i.test(rm.output)) return;
    throw new ResurrectionError(
      'INTERNAL',
      `Container ${name} exceeded its timeout and could not be removed: ${rm.output.trim().slice(-300)}`,
    );
  }

  /** Kill leftover containers for this job (e.g. after a crash). */
  async reap(): Promise<void> {
    const ps = await this.exec(['ps', '-q', '--filter', `label=reporevive.job=${this.opts.jobId}`]);
    const ids = ps.output.split(/\s+/).filter(Boolean);
    if (ids.length) await this.exec(['rm', '-f', ...ids]);
  }
}
