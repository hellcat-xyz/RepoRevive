import type { RuntimeProbeResult } from './core/types';

/** GET paths that may be probed: static, no parameters, no traversal. Validated before reaching the sandbox. */
export const PROBE_PATH_RE = /^\/[A-Za-z0-9/_.-]{0,120}$/;
export const PROBE_PORTS = [3000, 8080, 5000, 8000, 4000];
export const MAX_PROBE_PATHS = 10;

/**
 * Fixed probe program (never built from repository content). argv: startupMs, then paths. Polls the candidate
 * ports on 127.0.0.1 inside the same container until one answers, then GETs each path once and prints one
 * `RR-PROBE <json>` line per request. Exit 0: up and no 5xx; 2: never came up; 3: a 5xx answer.
 */
export const PROBE_SCRIPT = `
const http = require('http');
const [startup, ...paths] = process.argv.slice(1);
const ports = ${JSON.stringify(PROBE_PORTS)};
const deadline = Date.now() + Number(startup);
const get = (port, path) => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port, path, timeout: 5000 }, (res) => { res.resume(); resolve(res.statusCode); });
  req.on('timeout', () => { req.destroy(); resolve(null); });
  req.on('error', () => resolve(null));
});
(async () => {
  let port = null;
  while (port === null && Date.now() < deadline) {
    for (const p of ports) { if ((await get(p, '/')) !== null) { port = p; break; } }
    if (port === null) await new Promise((r) => setTimeout(r, 1000));
  }
  if (port === null) { console.log('RR-PROBE ' + JSON.stringify({ up: false })); process.exit(2); }
  console.log('RR-PROBE ' + JSON.stringify({ up: true, port }));
  let bad = false;
  for (const path of ['/', ...paths.filter((p) => p !== '/')]) {
    const status = await get(port, path);
    if (status === null || status >= 500) bad = true;
    console.log('RR-PROBE ' + JSON.stringify({ path, status }));
  }
  process.exit(bad ? 3 : 0);
})();
`;

/**
 * `sh -c` template: start the app in the background (start command from a fixed allow-list), run the probe, stop
 * the app, print the app log tail. `$START` comes from `runtimeStart`, never from repository content directly.
 */
export function probeCommand(start: string, startupMs: number, paths: string[]): string[] {
  if (
    !/^(?:npm run start|\/cache\/pm\/node_modules\/\.bin\/(?:pnpm|yarn) run start|node \/cache\/pm\/node_modules\/@yarnpkg\/cli-dist\/bin\/yarn\.js run start)$/.test(
      start,
    )
  )
    throw new Error(`Refusing runtime start command "${start.slice(0, 60)}"`);
  const safe = paths.filter((p) => PROBE_PATH_RE.test(p)).slice(0, MAX_PROBE_PATHS);
  const script =
    `PORT=3000 HOST=127.0.0.1 HOSTNAME=127.0.0.1 ${start} >/tmp/rr-app.log 2>&1 & APP=$!; ` +
    `node -e "$RR_PROBE" -- "$@"; CODE=$?; kill $APP 2>/dev/null; sleep 1; kill -9 $APP 2>/dev/null; ` +
    `echo '--- application log (tail) ---'; tail -c 6000 /tmp/rr-app.log; exit $CODE`;
  return ['sh', '-c', script, 'probe', String(startupMs), ...safe];
}

/** Pure parser of the probe output. */
export function parseProbe(
  output: string,
  exitCode: number,
  timedOut: boolean,
  durationMs: number,
): RuntimeProbeResult {
  const lines = [...output.matchAll(/^RR-PROBE (\{.*\})$/gm)].map((m) => {
    try {
      return JSON.parse(m[1]!) as { up?: boolean; port?: number; path?: string; status?: number | null };
    } catch {
      return {};
    }
  });
  const up = lines.find((l) => l.up !== undefined);
  const endpoints = lines
    .filter((l) => typeof l.path === 'string')
    .map((l) => ({ path: l.path!, status: l.status ?? null }));
  const logTail = output.split('--- application log (tail) ---')[1]?.trim().slice(-4000) ?? '';
  if (timedOut)
    return {
      status: 'timeout',
      detail: 'The runtime probe exceeded its time limit.',
      endpoints,
      durationMs,
      logTail,
    };
  if (!up?.up)
    return {
      status: 'failed',
      detail: `The application did not answer on ports ${PROBE_PORTS.join(', ')} within the startup time (network is disabled, so apps that need external services cannot start).`,
      endpoints,
      durationMs,
      logTail,
    };
  const bad = endpoints.filter((e) => e.status === null || e.status >= 500);
  return {
    status: exitCode === 0 && bad.length === 0 ? 'passed' : 'failed',
    detail:
      bad.length === 0
        ? `The application started on port ${up.port} and answered ${endpoints.length} GET request(s) without a server error.`
        : `Server errors or no answer for: ${bad.map((b) => `${b.path} (${b.status ?? 'no response'})`).join(', ')}.`,
    port: up.port,
    endpoints,
    durationMs,
    logTail,
  };
}
