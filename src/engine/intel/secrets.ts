import type { Finding, FindingSeverity } from './types';

/**
 * Secret detection and redaction. Secret values never leave this module: findings carry a masked
 * prefix and the length only, and `redactSecrets` is applied to log lines and LLM context.
 */

interface SecretRule {
  id: string;
  title: string;
  severity: FindingSeverity;
  /** Group 1 (if present) is the secret value; otherwise the whole match. */
  re: RegExp;
}

const RULES: SecretRule[] = [
  {
    id: 'private-key',
    title: 'Private key committed to the repository',
    severity: 'critical',
    re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g,
  },
  {
    id: 'aws-access-key',
    title: 'AWS access key ID',
    severity: 'critical',
    re: /\b((?:AKIA|ASIA)[0-9A-Z]{16})\b/g,
  },
  {
    id: 'github-token',
    title: 'GitHub token',
    severity: 'critical',
    re: /\b((?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{50,255})\b/g,
  },
  {
    id: 'gitlab-token',
    title: 'GitLab personal access token',
    severity: 'critical',
    re: /\b(glpat-[A-Za-z0-9_-]{20,})\b/g,
  },
  { id: 'slack-token', title: 'Slack token', severity: 'high', re: /\b(xox[abprs]-[A-Za-z0-9-]{10,})\b/g },
  {
    id: 'stripe-live-key',
    title: 'Stripe live secret key',
    severity: 'critical',
    re: /\b((?:sk|rk)_live_[A-Za-z0-9]{20,})\b/g,
  },
  { id: 'google-api-key', title: 'Google API key', severity: 'high', re: /\b(AIza[0-9A-Za-z_-]{35})\b/g },
  {
    id: 'openai-key',
    title: 'OpenAI API key',
    severity: 'critical',
    re: /\b(sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,})\b/g,
  },
  {
    id: 'anthropic-key',
    title: 'Anthropic API key',
    severity: 'critical',
    re: /\b(sk-ant-[A-Za-z0-9_-]{32,})\b/g,
  },
  {
    id: 'sendgrid-key',
    title: 'SendGrid API key',
    severity: 'high',
    re: /\b(SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43})\b/g,
  },
  { id: 'npm-token', title: 'npm access token', severity: 'critical', re: /\b(npm_[A-Za-z0-9]{36})\b/g },
  {
    id: 'credential-url',
    title: 'Credentials embedded in a connection URL',
    severity: 'high',
    re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqps?):\/\/[^\s:@/'"]+:([^\s@/'"]{6,})@/g,
  },
];

/** `password = "..."`, `API_KEY: '...'` with a literal, non-placeholder, high-entropy value. */
const ASSIGNMENT_RE =
  /\b([A-Za-z0-9_]*(?:password|passwd|secret|api[_-]?key|apikey|access[_-]?key|auth[_-]?token|private[_-]?key|client[_-]?secret)[A-Za-z0-9_]*)["']?\s*[:=]\s*["']([^"'\s]{8,200})["']/gi;

const PLACEHOLDER_RE =
  /^(?:x+|\*+|\.+|-+|0+|changeme|change[_-]?me|password|secret|example|sample|placeholder|dummy|test|testing|todo|none|null|undefined|your[_-].*|<.*>|\$\{.*\}|\{\{.*\}\}|%\(.*\)s|process\.env.*|os\.environ.*)$/i;

export function shannonEntropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

export function mask(value: string): string {
  const keep = value.length >= 12 ? 4 : 0;
  return `${value.slice(0, keep)}…[redacted ${value.length} chars]`;
}

function isPlaceholder(v: string): boolean {
  return PLACEHOLDER_RE.test(v) || /example|sample|dummy|placeholder|changeme|xxxx/i.test(v);
}

/** Replace every detected secret value in `text`. Safe to call on any string (bounded regexes). */
export function redactSecrets(text: string): string {
  let out = text;
  for (const r of RULES) {
    out = out.replace(r.re, (m: string, g1?: unknown) => {
      if (r.id === 'private-key') return '-----BEGIN PRIVATE KEY----- [redacted]';
      const v = typeof g1 === 'string' ? g1 : m;
      return m.replace(v, mask(v));
    });
  }
  return out.replace(ASSIGNMENT_RE, (m: string, _key: string, value: string) =>
    isPlaceholder(value) || shannonEntropy(value) < 3 ? m : m.replace(value, mask(value)),
  );
}

const EXAMPLE_PATH_RE =
  /(?:^|\/)(?:tests?|__tests__|spec|fixtures?|examples?|samples?|docs?|mocks?)\/|\.(?:test|spec)\.|\.example$|\.sample$|\.template$|\.dist$/i;

function lineIndex(text: string): (i: number) => number {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return (pos) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** Findings for secrets in one file. Evidence is masked; the value itself is never returned. */
export function scanSecrets(path: string, text: string): Finding[] {
  const out: Finding[] = [];
  const line = lineIndex(text);
  const exampleish = EXAMPLE_PATH_RE.test(path);
  const seen = new Set<string>();
  const push = (
    rule: string,
    title: string,
    severity: FindingSeverity,
    pos: number,
    value: string,
    generic: boolean,
  ) => {
    const ln = line(pos);
    const fp = `secret:${rule}:${path}:${ln}`;
    if (seen.has(fp)) return;
    seen.add(fp);
    out.push({
      fingerprint: fp,
      rule: `secret/${rule}`,
      category: 'secret',
      severity: exampleish ? 'medium' : severity,
      confidence: generic || exampleish ? 'medium' : 'high',
      title: `${title} in ${path}`,
      file: path,
      line: ln,
      evidence: `${path}:${ln}: ${mask(value)}`,
      rootCause:
        'A credential is stored in source control, where anyone with read access (and every fork and clone) can use it.',
      reproduction: `Inspect ${path} line ${ln}.`,
      suggestedRepair:
        'Revoke and rotate the credential with its provider, move it to an environment variable or secret store, and remove it from git history. RepoRevive does not rewrite history or rotate keys.',
      autoRepairSafe: false,
      source: 'static-analysis',
      status: 'open',
    });
  };

  for (const r of RULES) {
    for (const m of text.matchAll(r.re)) {
      const v = m[1] ?? m[0];
      if (r.id !== 'private-key' && isPlaceholder(v)) continue;
      push(r.id, r.title, r.severity, m.index!, r.id === 'private-key' ? 'PRIVATE KEY' : v, false);
      if (out.length > 50) return out;
    }
  }
  for (const m of text.matchAll(ASSIGNMENT_RE)) {
    const value = m[2]!;
    if (isPlaceholder(value) || shannonEntropy(value) < 3.5 || /^[a-z]+$/i.test(value)) continue;
    push('hardcoded-credential', `Hard-coded credential "${m[1]}"`, 'high', m.index!, value, true);
    if (out.length > 50) break;
  }
  return out;
}

const SENSITIVE_KEY_RE =
  /(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|ACCESS_?KEY|PRIVATE|CREDENTIAL|DATABASE_URL|DSN)/i;

/** A committed `.env` file (not an example) with non-empty sensitive values. Only key names are reported. */
export function scanEnvFile(path: string, text: string): Finding | null {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (/\.(?:example|sample|template|dist|defaults?)$/i.test(name) || /example|sample|template/i.test(name))
    return null;
  const keys: string[] = [];
  for (const l of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][\w.]*)\s*=\s*(.*)$/.exec(l);
    if (!m) continue;
    const v = m[2]!.trim().replace(/^["']|["']$/g, '');
    if (v && !isPlaceholder(v) && SENSITIVE_KEY_RE.test(m[1]!)) keys.push(m[1]!);
  }
  if (keys.length === 0) return null;
  return {
    fingerprint: `secret:committed-env:${path}`,
    rule: 'secret/committed-env',
    category: 'secret',
    severity: 'high',
    confidence: 'high',
    title: `Environment file with secrets committed: ${path}`,
    file: path,
    evidence: `${path} sets ${keys.length} sensitive variable(s): ${keys.slice(0, 10).join(', ')} (values redacted)`,
    rootCause: 'A local environment file was committed instead of being listed in .gitignore.',
    reproduction: `git ls-files ${path}`,
    suggestedRepair: `Rotate the listed credentials, delete ${path} from the repository, add it to .gitignore, and commit a ${name}.example with placeholder values.`,
    autoRepairSafe: false,
    source: 'static-analysis',
    status: 'open',
  };
}
