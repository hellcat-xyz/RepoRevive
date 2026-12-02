import { assertSafeCommand } from './core/command';
import { ResurrectionError } from './core/errors';
import { imageFamily, isAllowedImage } from './core/images';
import type { EventSink, Sandbox } from './core/ports';
import type {
  CheckResult,
  Issue,
  RuntimeProbeResult,
  RuntimeSelection,
  StepName,
  StepResult,
  VerificationResult,
} from './core/types';
import { STEP_NAMES } from './core/types';
import { scoreSteps, uniqueIssues } from './core/verification';
import { redactSecrets } from './intel/secrets';
import type { Workspace } from './core/workspace';
import type { Ecosystem } from './ecosystems/types';
import { parseProbe, PROBE_SCRIPT, probeCommand } from './runtime-probe';

const displayOf = (command: string[]) =>
  command[0] === 'sh' ? command.slice(2).join(' ') : command.join(' ');

export interface VerifierOptions {
  timeouts: Record<StepName, number>;
  networkForBuild: boolean;
  cacheDir: string;
  /** Extra env for every sandbox command (allow-listed, no secrets). */
  env?: Record<string, string>;
  /** Extra file-based issues re-checked on every verification (e.g. vulnerable dependencies). */
  extraIssues?: () => Promise<Issue[]>;
}

export interface VerifyOptions {
  /** Force a fresh dependency install even if inputs are unchanged. */
  clean?: boolean;
  label?: string;
}

export interface Verification extends VerificationResult {
  runtimeSelection: RuntimeSelection;
  warnings: string[];
}

/** Runs install/build/test for the current workspace state and diagnoses failures. */
export class Verifier {
  private lastInstall: { fingerprint: string; result: StepResult } | null = null;
  readonly warnings = new Set<string>();

  constructor(
    private readonly ws: Workspace,
    private readonly eco: Ecosystem,
    private readonly sandbox: Sandbox,
    private readonly sink: EventSink,
    private readonly opts: VerifierOptions,
  ) {}

  async runtime(): Promise<RuntimeSelection> {
    return this.eco.selectRuntime(this.ws);
  }

  async verify(o: VerifyOptions = {}): Promise<Verification> {
    const runtime = await this.runtime();
    for (const w of runtime.warnings) this.warnings.add(w);
    if (!isAllowedImage(runtime.image) || imageFamily(runtime.image) !== runtime.family)
      throw new ResurrectionError(
        'INTERNAL',
        `Runtime image ${runtime.image} is not allowed for ${runtime.family}`,
      );
    const plan = await this.eco.plan(this.ws, runtime, this.opts.timeouts);
    for (const p of plan) if (p.command) assertSafeCommand(p.command);
    for (const f of this.eco.manifestFiles ?? []) await this.ws.protect(f);
    // Static sites have no commands, so no container image is needed.
    if (plan.some((p) => p.command))
      await this.sandbox.ensureImage(runtime.image, (line) =>
        this.sink.emit({ type: 'log', level: 'debug', message: line, source: 'docker' }),
      );
    const fingerprint = await this.eco.installFingerprint(this.ws, runtime);
    const steps = {} as Record<StepName, StepResult>;

    for (const name of STEP_NAMES) {
      const p = plan.find((x) => x.step === name)!;
      if (!p.command) {
        steps[name] = {
          step: name,
          status: 'skipped',
          skipReason: p.skipReason ?? 'not-applicable',
          durationMs: 0,
          logTail: '',
        };
        continue;
      }
      if (name !== 'install' && steps.install.status !== 'passed') {
        steps[name] = {
          step: name,
          status: 'skipped',
          skipReason: 'blocked',
          durationMs: 0,
          logTail: 'Skipped: install failed.',
        };
        continue;
      }
      if (
        name === 'install' &&
        !o.clean &&
        this.lastInstall?.fingerprint === fingerprint &&
        this.lastInstall.result.status === 'passed'
      ) {
        steps.install = this.lastInstall.result;
        this.sink.emit({
          type: 'log',
          level: 'info',
          message: 'Dependencies unchanged; reusing the installed dependencies.',
          source: 'install',
        });
        continue;
      }
      steps[name] = await this.runStep(
        name,
        p.command,
        p.network === 'none' && this.opts.networkForBuild ? 'bridge' : p.network,
        p.timeoutMs,
        runtime,
      );
      if (name === 'install') {
        let r = steps.install;
        const issues = r.status === 'failed' ? await this.eco.diagnose(r, { ws: this.ws, runtime }) : [];
        if (issues.length > 0 && issues.every((i) => i.kind === 'network')) {
          this.sink.emit({
            type: 'log',
            level: 'warn',
            message: 'Network error during install; retrying once.',
            source: 'install',
          });
          r = await this.runStep(name, p.command, p.network, p.timeoutMs, runtime);
          steps.install = r;
        }
        for (const w of this.eco.warningsFromLogs(r.logTail)) this.warnings.add(`Deprecated: ${w}`);
        this.lastInstall = { fingerprint, result: r };
      }
    }

    const issues: Issue[] = [];
    for (const name of STEP_NAMES) {
      const r = steps[name];
      if (r.status === 'failed' || r.status === 'timeout')
        issues.push(...(await this.eco.diagnose(r, { ws: this.ws, runtime })));
    }
    issues.push(...(await this.eco.staticIssues(this.ws)));
    if (this.opts.extraIssues) issues.push(...(await this.opts.extraIssues()));

    return {
      runtime: runtime.image,
      runtimeSelection: runtime,
      steps,
      issues: uniqueIssues(issues),
      score: scoreSteps(steps),
      warnings: [...this.warnings],
    };
  }

  /**
   * Additional checks (type check, lint, vet) on the current workspace state, after `verify` installed the
   * dependencies. They never decide whether a fix is kept. A check cannot run when install did not pass (`blocked`).
   */
  async runChecks(v: Pick<VerificationResult, 'steps'>): Promise<CheckResult[]> {
    if (!this.eco.checks) return [];
    const runtime = await this.runtime();
    const plans = await this.eco.checks(this.ws, runtime, this.opts.timeouts.build);
    const out: CheckResult[] = [];
    for (const c of plans) {
      assertSafeCommand(c.command);
      const display = displayOf(c.command);
      if (v.steps.install.status !== 'passed') {
        out.push({
          id: c.id,
          label: c.label,
          status: 'blocked',
          command: display,
          durationMs: 0,
          logTail: 'Not run: dependencies were not installed.',
        });
        continue;
      }
      const res = await this.exec('verify', c.label, c.command, this.checkNetwork(), c.timeoutMs, runtime);
      const status = res.timedOut ? 'timeout' : res.exitCode === 0 ? 'passed' : 'failed';
      this.sink.emit({
        type: 'log',
        level: status === 'passed' ? 'success' : 'warn',
        message: `${c.label} ${status}${status === 'failed' ? ` (exit ${res.exitCode})` : ''}`,
        source: 'verify',
      });
      out.push({
        id: c.id,
        label: c.label,
        status,
        command: display,
        durationMs: res.durationMs,
        logTail: redactSecrets(res.output).split(/\r?\n/).slice(-60).join('\n'),
      });
    }
    return out;
  }

  /**
   * Runtime probe: start the application inside the sandbox (network none), GET each path over 127.0.0.1 from
   * inside the same container, then stop it. Never affects acceptance of fixes. `paths` are re-validated.
   */
  async probeRuntime(
    v: Pick<VerificationResult, 'steps'>,
    paths: string[],
    startupTimeoutMs: number,
  ): Promise<RuntimeProbeResult> {
    const notRun = (status: RuntimeProbeResult['status'], detail: string): RuntimeProbeResult => ({
      status,
      detail,
      endpoints: [],
      durationMs: 0,
      logTail: '',
    });
    const start = this.eco.runtimeStart ? await this.eco.runtimeStart(this.ws) : null;
    if (!start) return notRun('not-applicable', 'The project has no start script, so it cannot be started.');
    if (v.steps.install.status !== 'passed')
      return notRun('blocked', 'Not run: dependencies were not installed.');
    if (v.steps.build.status === 'failed' || v.steps.build.status === 'timeout')
      return notRun('blocked', 'Not run: the build did not pass.');
    const runtime = await this.runtime();
    let command: string[];
    try {
      command = assertSafeCommand(probeCommand(start, startupTimeoutMs, paths));
    } catch (err) {
      return notRun('not-applicable', err instanceof Error ? err.message : String(err));
    }
    const timeoutMs = startupTimeoutMs + 6_000 * (paths.length + 1) + 15_000;
    const res = await this.exec('verify', 'runtime probe', command, 'none', timeoutMs, runtime, {
      RR_PROBE: PROBE_SCRIPT,
    });
    const result = parseProbe(redactSecrets(res.output), res.exitCode, res.timedOut, res.durationMs);
    this.sink.emit({
      type: 'log',
      level: result.status === 'passed' ? 'success' : 'warn',
      message: `Runtime probe ${result.status}: ${result.detail}`,
      source: 'verify',
    });
    return result;
  }

  private checkNetwork(): 'none' | 'bridge' {
    return this.opts.networkForBuild ? 'bridge' : 'none';
  }

  private async exec(
    source: 'verify',
    label: string,
    command: string[],
    network: 'none' | 'bridge',
    timeoutMs: number,
    runtime: RuntimeSelection,
    extraEnv: Record<string, string> = {},
  ) {
    this.sink.emit({
      type: 'log',
      level: 'info',
      message: `$ ${label === 'runtime probe' ? 'start the app and probe it on 127.0.0.1' : displayOf(command)}   (${runtime.label}, network: ${network})`,
      source,
    });
    const res = await this.sandbox.run(
      {
        image: runtime.image,
        command,
        workdir: this.ws.root,
        cacheDir: this.opts.cacheDir,
        network,
        timeoutMs,
        env: { ...this.opts.env, ...this.eco.sandboxEnv(runtime), ...extraEnv },
        label: label === 'runtime probe' ? 'probe' : 'check',
      },
      (line) => this.sink.emit({ type: 'log', level: 'debug', message: line, source }),
    );
    await this.ws.restoreTracked();
    return res;
  }

  private async runStep(
    step: StepName,
    command: string[],
    network: 'none' | 'bridge',
    timeoutMs: number,
    runtime: RuntimeSelection,
  ): Promise<StepResult> {
    const display = displayOf(command);
    this.sink.emit({
      type: 'log',
      level: 'info',
      message: `$ ${display}   (${runtime.label}, network: ${network})`,
      source: step,
    });
    const res = await this.sandbox.run(
      {
        image: runtime.image,
        command,
        workdir: this.ws.root,
        cacheDir: this.opts.cacheDir,
        network,
        timeoutMs,
        env: { ...this.opts.env, ...this.eco.sandboxEnv(runtime) },
        label: step,
      },
      (line) => this.sink.emit({ type: 'log', level: 'debug', message: line, source: step }),
    );
    // Commands such as `npm install` may rewrite tracked files; restore the engine's view.
    await this.ws.restoreTracked();
    const status = res.timedOut ? 'timeout' : res.exitCode === 0 ? 'passed' : 'failed';
    this.sink.emit({
      type: 'log',
      level: status === 'passed' ? 'success' : 'error',
      message: `${step} ${status}${status === 'failed' ? ` (exit ${res.exitCode})` : ''} in ${(res.durationMs / 1000).toFixed(1)}s`,
      source: step,
    });
    return {
      step,
      status,
      command: display,
      exitCode: res.exitCode,
      durationMs: res.durationMs,
      // Repository output can print credentials; nothing downstream (diagnosis, report, DB) sees them.
      logTail: redactSecrets(res.output),
    };
  }
}
