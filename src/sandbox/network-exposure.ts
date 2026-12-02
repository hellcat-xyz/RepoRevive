/**
 * Network exposure preflight. Clone and dependency install run with network access (the registries need it),
 * and install runs repository code (npm lifecycle scripts, setup.py). From the Docker bridge such code can reach
 * more than the internet: on Docker Desktop `host.docker.internal` forwards to services the host published on
 * 127.0.0.1 (for example RepoRevive's own PostgreSQL), and cloud VMs expose an instance-metadata endpoint with
 * credentials. With database access a repository could rewrite reports, patches and publication rows.
 *
 * The worker probes these addresses from a sandbox container before it accepts jobs and refuses to start when
 * any of them answers, unless the operator explicitly accepts the risk (SANDBOX_ALLOW_EXPOSED_SERVICES=true).
 * Pure helpers here; the probe itself is `DockerSandbox.probeTcp`.
 */

export const TARGET_RE =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?:\d{1,5}$/i;

export function isValidTarget(t: string): boolean {
  if (t.length > 260 || !TARGET_RE.test(t)) return false;
  const port = Number(t.slice(t.lastIndexOf(':') + 1));
  return port >= 1 && port <= 65535;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);
/** Names and addresses through which a bridge container reaches its host. */
const HOST_ALIASES = ['host.docker.internal', 'gateway.docker.internal', '172.17.0.1'];
/** Cloud instance-metadata service (AWS, GCP, Azure, ...). */
export const METADATA_TARGET = '169.254.169.254:80';

/** Addresses a sandbox container must not be able to reach, derived from the worker's own configuration. */
export function exposureTargets(databaseUrl: string): string[] {
  const targets = new Set<string>([METADATA_TARGET]);
  try {
    const u = new URL(databaseUrl);
    const port = u.port || '5432';
    const host = u.hostname.toLowerCase();
    if (LOOPBACK.has(host)) for (const h of HOST_ALIASES) targets.add(`${h}:${port}`);
    else targets.add(`${host}:${port}`);
  } catch {
    // An unparsable DATABASE_URL fails config validation elsewhere; probe the generic aliases anyway.
    for (const h of HOST_ALIASES) targets.add(`${h}:5432`);
  }
  return [...targets].filter(isValidTarget);
}

export interface ExposureVerdict {
  ok: boolean;
  exposed: string[];
  message: string;
}

export function exposureVerdict(results: Record<string, boolean>, allowExposed: boolean): ExposureVerdict {
  const exposed = Object.entries(results)
    .filter(([, open]) => open)
    .map(([t]) => t)
    .sort();
  if (exposed.length === 0)
    return {
      ok: true,
      exposed,
      message: 'Sandbox network preflight: no host or metadata service reachable.',
    };
  const list = exposed.join(', ');
  if (allowExposed)
    return {
      ok: true,
      exposed,
      message: `WARNING: repository install scripts can reach ${list}. Accepted because SANDBOX_ALLOW_EXPOSED_SERVICES=true.`,
    };
  return {
    ok: false,
    exposed,
    message:
      `Refusing to run jobs: sandbox containers with network access can reach ${list}. Repository install ` +
      'scripts could use this to read or modify the database or steal instance credentials. Block this traffic ' +
      '(firewall the Docker bridge, do not publish the database to the host, use IMDSv2 with hop limit 1), or set ' +
      'SANDBOX_ALLOW_EXPOSED_SERVICES=true to accept the risk on a trusted, single-user machine.',
  };
}
