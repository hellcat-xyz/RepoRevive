import { stripCComments, stripPython } from './imports';
import { redactSecrets } from './secrets';
import type { Confidence, Finding, FindingCategory, FindingSeverity } from './types';

/**
 * Deterministic security, bug-pattern and configuration rules. Each rule has a narrow shape so it can
 * state its confidence honestly; none of them auto-repairs code.
 */

interface LineRule {
  id: string;
  languages: string[];
  category: FindingCategory;
  severity: FindingSeverity;
  confidence: Confidence;
  title: string;
  re: RegExp;
  /** Extra condition on the whole (comment-stripped) file. */
  fileFilter?: RegExp;
  /** Extra condition on the matched line. */
  lineFilter?: (line: string) => boolean;
  rootCause: string;
  repair: string;
  includeTests?: boolean;
  pathFilter?: RegExp;
}

const JS = ['JavaScript', 'TypeScript', 'Vue', 'Svelte'];
const SQL_KW = '(?:SELECT|INSERT|UPDATE|DELETE|DROP|CREATE|ALTER)\\b';

const RULES: LineRule[] = [
  // ---------- JavaScript / TypeScript
  {
    id: 'security/command-injection',
    languages: JS,
    category: 'security',
    severity: 'high',
    confidence: 'medium',
    title: 'Shell command built from dynamic input',
    re: /\b(?:exec|execSync)\s*\(\s*(?:`[^`]*\$\{|[A-Za-z_$][\w$.]*\s*\+|['"][^'"]*['"]\s*\+)/,
    fileFilter: /child_process/,
    rootCause:
      'exec/execSync run the string through a shell. Interpolated values can inject extra shell commands.',
    repair: 'Use execFile/spawn with an argument array, or validate the value against a strict allow-list.',
  },
  {
    id: 'security/eval',
    languages: JS,
    category: 'security',
    severity: 'high',
    confidence: 'medium',
    title: 'eval or Function constructor on a non-literal value',
    re: /(?<![\w$.])(?:eval\s*\(\s*(?!['"`][^'"`]*['"`]\s*\))|new\s+Function\s*\()/,
    rootCause:
      'Evaluating dynamic strings executes arbitrary code if any part of the value is attacker-controlled.',
    repair: 'Replace eval with JSON.parse, a lookup table, or explicit parsing.',
  },
  {
    id: 'security/sql-injection',
    languages: JS,
    category: 'security',
    severity: 'high',
    confidence: 'medium',
    title: 'SQL query built with string interpolation',
    re: new RegExp(
      `\\.(?:query|raw|execute|\\$queryRawUnsafe|\\$executeRawUnsafe)\\s*\\(\\s*(?:\`[^\`]*${SQL_KW}[^\`]*\\$\\{|['"][^'"]*${SQL_KW}[^'"]*['"]\\s*\\+)`,
      'i',
    ),
    rootCause: 'Values concatenated into SQL text can change the query (SQL injection).',
    repair:
      'Use parameterised queries (placeholders with a values array, or a tagged template such as sql``).',
  },
  {
    id: 'security/path-traversal',
    languages: JS,
    category: 'security',
    severity: 'high',
    confidence: 'medium',
    title: 'File path taken from request input',
    re: /\b(?:res\.sendFile|res\.download|fs\.(?:readFile|readFileSync|createReadStream|writeFile|writeFileSync|unlink|unlinkSync))\s*\([^)]*\breq\.(?:params|query|body)\b/,
    rootCause:
      'A request value reaches a filesystem call, so "../" sequences can read or write outside the intended folder.',
    repair:
      'Resolve the path against a fixed root and reject results outside it, or map ids to files server-side.',
  },
  {
    id: 'security/tls-verification-disabled',
    languages: JS,
    category: 'security',
    severity: 'medium',
    confidence: 'high',
    title: 'TLS certificate verification disabled',
    re: /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0/,
    rootCause: 'Without certificate verification any network attacker can impersonate the server.',
    repair: 'Remove the override and trust the required CA explicitly (ca option) if a private CA is used.',
  },
  {
    id: 'security/jwt-alg-none',
    languages: JS,
    category: 'security',
    severity: 'critical',
    confidence: 'high',
    title: 'JWT verification accepts the "none" algorithm',
    re: /algorithms\s*:\s*\[[^\]]*['"]none['"]/,
    rootCause: 'Tokens with alg "none" carry no signature, so anyone can forge them.',
    repair: 'Allow only the signing algorithm the issuer uses (for example ["HS256"] or ["RS256"]).',
  },
  {
    id: 'bug/async-foreach',
    languages: JS,
    category: 'bug',
    severity: 'medium',
    confidence: 'medium',
    title: 'async callback passed to forEach is never awaited',
    re: /\.forEach\(\s*async\b/,
    rootCause:
      'Array.prototype.forEach ignores returned promises: the caller continues before the work finishes and rejections are unhandled.',
    repair: 'Use for...of with await, or await Promise.all(items.map(async ...)).',
  },
  // ---------- Python
  {
    id: 'security/command-injection',
    languages: ['Python'],
    category: 'security',
    severity: 'high',
    confidence: 'medium',
    title: 'subprocess call with shell=True',
    re: /\bsubprocess\.\w+\([^)]*shell\s*=\s*True/,
    rootCause: 'shell=True passes the command through /bin/sh; interpolated values can inject commands.',
    repair: 'Pass an argument list and drop shell=True.',
  },
  {
    id: 'security/command-injection',
    languages: ['Python'],
    category: 'security',
    severity: 'high',
    confidence: 'medium',
    title: 'os.system/os.popen with a dynamic command',
    re: /\bos\.(?:system|popen)\(\s*(?:f['"]|[A-Za-z_][\w.]*\s*\+|['"][^'"]*['"]\s*(?:%|\+|\.format))/,
    rootCause: 'The command string is built from variables and executed by a shell.',
    repair: 'Use subprocess.run with an argument list.',
  },
  {
    id: 'security/unsafe-deserialization',
    languages: ['Python'],
    category: 'security',
    severity: 'medium',
    confidence: 'medium',
    title: 'pickle deserialization',
    re: /\b(?:c?[pP]ickle|dill)\.loads?\(/,
    rootCause: 'Unpickling attacker-controlled data executes arbitrary code.',
    repair: 'Use JSON or another data-only format for untrusted input.',
  },
  {
    id: 'security/unsafe-yaml-load',
    languages: ['Python'],
    category: 'security',
    severity: 'medium',
    confidence: 'high',
    title: 'yaml.load without a safe Loader',
    re: /\byaml\.load\(/,
    lineFilter: (l) => !/SafeLoader|CSafeLoader|BaseLoader/.test(l),
    rootCause:
      'yaml.load with the default/full loader can construct arbitrary Python objects; PyYAML 6 also requires Loader=.',
    repair: 'Use yaml.safe_load(...) or yaml.load(..., Loader=yaml.SafeLoader).',
  },
  {
    id: 'security/sql-injection',
    languages: ['Python'],
    category: 'security',
    severity: 'high',
    confidence: 'medium',
    title: 'SQL query built with string formatting',
    re: new RegExp(
      `\\.execute\\(\\s*(?:f['"][^'"]*${SQL_KW}|['"][^'"]*${SQL_KW}[^'"]*['"]\\s*(?:%|\\+|\\.format))`,
      'i',
    ),
    rootCause: 'Formatting values into SQL text allows SQL injection.',
    repair: 'Use the driver placeholders: cursor.execute("... WHERE id = %s", (value,)).',
  },
  {
    id: 'security/tls-verification-disabled',
    languages: ['Python'],
    category: 'security',
    severity: 'medium',
    confidence: 'high',
    title: 'HTTP request with verify=False',
    re: /\brequests\.\w+\([^)]*verify\s*=\s*False/,
    rootCause: 'Certificate verification is disabled for this request.',
    repair: 'Remove verify=False, or pass verify="/path/to/ca.pem" for a private CA.',
  },
  {
    id: 'security/eval',
    languages: ['Python'],
    category: 'security',
    severity: 'high',
    confidence: 'medium',
    title: 'eval/exec on a non-literal value',
    re: /(?<![\w.])(?:eval|exec)\(\s*(?!['"])/,
    rootCause: 'eval/exec run arbitrary code when the argument can be influenced by users.',
    repair: 'Use ast.literal_eval for literals, or explicit parsing.',
  },
  {
    id: 'configuration/django-debug',
    languages: ['Python'],
    category: 'configuration',
    severity: 'low',
    confidence: 'medium',
    title: 'Django DEBUG enabled in settings',
    re: /^\s*DEBUG\s*=\s*True\b/,
    pathFilter: /settings[\w/]*\.py$/,
    rootCause: 'DEBUG=True exposes stack traces and settings if this file is used in production.',
    repair: 'Read DEBUG from the environment and default it to False.',
  },
  {
    id: 'bug/mutable-default-argument',
    languages: ['Python'],
    category: 'bug',
    severity: 'medium',
    confidence: 'high',
    title: 'Mutable default argument',
    re: /^\s*(?:async\s+)?def\s+\w+\([^)]*=\s*(?:\[\s*\]|\{\s*\}|set\(\s*\)|list\(\s*\)|dict\(\s*\))/,
    rootCause:
      'Default values are evaluated once, so the same list/dict is shared between calls and accumulates state.',
    repair: 'Default to None and create the list/dict inside the function.',
  },
  {
    id: 'bug/bare-except',
    languages: ['Python'],
    category: 'bug',
    severity: 'low',
    confidence: 'high',
    title: 'Bare except clause',
    re: /^\s*except\s*:/,
    rootCause: 'A bare except also catches KeyboardInterrupt and SystemExit and hides real errors.',
    repair: 'Catch the specific exceptions (or Exception) and log them.',
  },
  // ---------- Go
  {
    id: 'security/command-injection',
    languages: ['Go'],
    category: 'security',
    severity: 'high',
    confidence: 'medium',
    title: 'exec.Command("sh", "-c", ...) with a dynamic command',
    re: /exec\.Command(?:Context)?\([^)]*"(?:sh|bash)"\s*,\s*"-c"\s*,\s*(?!")/,
    rootCause: 'The command string is interpreted by a shell; dynamic parts can inject commands.',
    repair: 'Call the program directly with separate arguments.',
  },
  {
    id: 'security/sql-injection',
    languages: ['Go'],
    category: 'security',
    severity: 'high',
    confidence: 'medium',
    title: 'SQL query built with fmt.Sprintf',
    re: /\.(?:Query|QueryRow|Exec)(?:Context)?\([^)]*fmt\.Sprintf\(/,
    rootCause: 'Formatting values into SQL text allows SQL injection.',
    repair: 'Use placeholders ($1 or ?) and pass values as arguments.',
  },
  {
    id: 'security/tls-verification-disabled',
    languages: ['Go'],
    category: 'security',
    severity: 'medium',
    confidence: 'high',
    title: 'TLS InsecureSkipVerify enabled',
    re: /InsecureSkipVerify\s*:\s*true/,
    rootCause: 'Certificate verification is disabled.',
    repair: 'Remove InsecureSkipVerify and configure RootCAs for private CAs.',
  },
  // ---------- Java / Kotlin / C#
  {
    id: 'security/command-injection',
    languages: ['Java', 'Kotlin'],
    category: 'security',
    severity: 'high',
    confidence: 'medium',
    title: 'Runtime.exec with a concatenated command',
    re: /Runtime\.getRuntime\(\)\.exec\([^)]*\+/,
    rootCause: 'The command string is built from variables.',
    repair: 'Use ProcessBuilder with a fixed program and separate arguments.',
  },
  {
    id: 'security/sql-injection',
    languages: ['Java', 'Kotlin'],
    category: 'security',
    severity: 'high',
    confidence: 'medium',
    title: 'SQL built by string concatenation',
    re: new RegExp(
      `\\.(?:executeQuery|executeUpdate|execute|prepareStatement|createQuery|createNativeQuery)\\(\\s*"[^"]*${SQL_KW}[^"]*"\\s*\\+`,
      'i',
    ),
    rootCause: 'Concatenated values can change the SQL statement.',
    repair: 'Use PreparedStatement placeholders or named JPA parameters.',
  },
  {
    id: 'security/unsafe-deserialization',
    languages: ['Java', 'Kotlin'],
    category: 'security',
    severity: 'medium',
    confidence: 'medium',
    title: 'Java object deserialization',
    re: /new\s+ObjectInputStream\s*\(/,
    rootCause: 'Deserializing untrusted streams can execute gadget chains.',
    repair: 'Avoid native serialization for untrusted data, or use an ObjectInputFilter allow-list.',
  },
  {
    id: 'security/sql-injection',
    languages: ['C#'],
    category: 'security',
    severity: 'high',
    confidence: 'medium',
    title: 'SqlCommand built by string concatenation',
    re: new RegExp(
      `new\\s+SqlCommand\\(\\s*\\$?"[^"]*${SQL_KW}[^"]*"\\s*\\+|new\\s+SqlCommand\\(\\s*\\$"[^"]*${SQL_KW}[^"]*\\{`,
      'i',
    ),
    rootCause: 'Values in the SQL text allow SQL injection.',
    repair: 'Use SqlParameter placeholders.',
  },
];

function strip(language: string, text: string): string {
  if (language === 'Python') return stripPython(text);
  return stripCComments(text, { backtick: JS.includes(language) });
}

/** Findings from line rules for one source file. */
export function scanSource(path: string, language: string, text: string, isTest: boolean): Finding[] {
  const rules = RULES.filter((r) => r.languages.includes(language) && (isTest ? r.includeTests : true));
  if (rules.length === 0) return [];
  const clean = strip(language, text);
  const lines = clean.split('\n');
  const original = text.split('\n');
  const out: Finding[] = [];
  for (const r of rules) {
    if (r.fileFilter && !r.fileFilter.test(clean)) continue;
    if (r.pathFilter && !r.pathFilter.test(path)) continue;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]!;
      if (l.length > 2000 || !r.re.test(l) || (r.lineFilter && !r.lineFilter(l))) continue;
      const ln = i + 1;
      out.push({
        fingerprint: `${r.id}:${path}:${ln}`,
        rule: r.id,
        category: r.category,
        severity: r.severity,
        confidence: r.confidence,
        title: `${r.title} (${path}:${ln})`,
        file: path,
        line: ln,
        evidence: redactSecrets((original[i] ?? l).trim().slice(0, 240)),
        rootCause: r.rootCause,
        reproduction: `Static rule ${r.id} matched ${path}:${ln}.`,
        suggestedRepair: r.repair,
        autoRepairSafe: false,
        source: 'static-analysis',
        status: 'open',
      });
      if (out.length >= 40) return out;
    }
  }
  return out;
}

// ---------------------------------------------------------------- Dockerfile

const EOL: Record<string, { version: string; date: string }[]> = {
  node: [
    { version: '14', date: '2023-04-30' },
    { version: '16', date: '2023-09-11' },
    { version: '18', date: '2025-04-30' },
    { version: '20', date: '2026-04-30' },
    { version: '22', date: '2027-04-30' },
  ],
  python: [
    { version: '3.7', date: '2023-06-27' },
    { version: '3.8', date: '2024-10-07' },
    { version: '3.9', date: '2025-10-31' },
    { version: '3.10', date: '2026-10-31' },
  ],
};

export function eolOf(image: string, tag: string, now: Date): string | null {
  const repo = image.split('/').pop()!;
  if (repo === 'openjdk') return 'the openjdk image is deprecated and no longer updated';
  const table = EOL[repo];
  if (!table) return null;
  const m = /^(\d+)(?:\.(\d+))?/.exec(tag);
  if (!m) return null;
  const key = repo === 'python' ? `${m[1]}.${m[2] ?? ''}` : m[1]!;
  const row = table.find((e) => e.version === key);
  if (row)
    return Date.parse(row.date) < now.getTime() ? `${repo} ${tag} reached end of life on ${row.date}` : null;
  if (repo === 'node' && Number(m[1]) < 14) return `${repo} ${tag} is long past end of life`;
  if (repo === 'python' && (m[1] === '2' || (m[1] === '3' && Number(m[2]) < 7)))
    return `${repo} ${tag} is long past end of life`;
  return null;
}

export function scanDockerfile(path: string, text: string, now: Date): Finding[] {
  const out: Finding[] = [];
  const stages = new Set<string>();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i.exec(lines[i]!);
    if (!m) continue;
    const ref = m[1]!;
    if (m[2]) stages.add(m[2].toLowerCase());
    if (ref === 'scratch' || ref.includes('$') || stages.has(ref.toLowerCase())) continue;
    const ln = i + 1;
    const at = ref.indexOf('@');
    const nameTag = at === -1 ? ref : ref.slice(0, at);
    const colon = nameTag.lastIndexOf(':');
    const hasTag = colon > nameTag.lastIndexOf('/');
    const image = hasTag ? nameTag.slice(0, colon) : nameTag;
    const tag = hasTag ? nameTag.slice(colon + 1) : '';
    if (at === -1 && (!hasTag || tag === 'latest')) {
      out.push({
        fingerprint: `configuration/unpinned-base-image:${path}:${ln}`,
        rule: 'configuration/unpinned-base-image',
        category: 'configuration',
        severity: 'medium',
        confidence: 'high',
        title: `Base image ${ref} is not pinned (${path}:${ln})`,
        file: path,
        line: ln,
        evidence: lines[i]!.trim(),
        rootCause:
          'Without a version tag the build silently picks up whatever "latest" is today, so builds are not reproducible.',
        reproduction: `docker build -f ${path} .`,
        suggestedRepair: 'Pin a specific version tag (and optionally a digest).',
        autoRepairSafe: false,
        source: 'static-analysis',
        status: 'open',
      });
    }
    const eol = tag ? eolOf(image, tag, now) : null;
    if (eol) {
      out.push({
        fingerprint: `configuration/eol-base-image:${path}:${ln}`,
        rule: 'configuration/eol-base-image',
        category: 'configuration',
        severity: 'high',
        confidence: 'high',
        title: `End-of-life base image ${ref} (${path}:${ln})`,
        file: path,
        line: ln,
        evidence: `${lines[i]!.trim()} — ${eol}`,
        rootCause: 'End-of-life images no longer receive security updates.',
        reproduction: `docker build -f ${path} .`,
        suggestedRepair: 'Move to a supported release and re-run the build and tests.',
        autoRepairSafe: false,
        source: 'static-analysis',
        status: 'open',
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------- environment variables

const ENV_RES: RegExp[] = [
  /process\.env\.([A-Z_][A-Z0-9_]*)/g,
  /process\.env\[\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*\]/g,
  /import\.meta\.env\.([A-Z_][A-Z0-9_]*)/g,
  /os\.environ\[\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*\]/g,
  /os\.(?:environ\.get|getenv)\(\s*['"]([A-Z_][A-Z0-9_]*)['"]/g,
  /env::var(?:_os)?\(\s*"([A-Z_][A-Z0-9_]*)"/g,
  /os\.(?:Getenv|LookupEnv)\(\s*"([A-Z_][A-Z0-9_]*)"/g,
  /System\.getenv\(\s*"([A-Z_][A-Z0-9_]*)"/g,
  /Environment\.GetEnvironmentVariable\(\s*"([A-Z_][A-Z0-9_]*)"/g,
];
const AMBIENT =
  /^(?:NODE_ENV|CI|PATH|HOME|PWD|TZ|LANG|DEBUG|PORT|HOST|HOSTNAME|SHELL|USER|TERM|TMPDIR|npm_\w+|VERCEL\w*|GITHUB_\w+|RUNNER_\w+|NEXT_RUNTIME|NEXT_PHASE|JEST_WORKER_ID|VITEST\w*|PYTHON\w*|GO\w*|CARGO\w*|RUST\w*|JAVA_HOME|MODE|DEV|PROD|SSR|BASE_URL)$/;

export function envReferences(text: string): Set<string> {
  const out = new Set<string>();
  for (const re of ENV_RES) for (const m of text.matchAll(re)) out.add(m[1]!);
  return out;
}

export function envExampleKeys(text: string): Set<string> {
  const out = new Set<string>();
  for (const l of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?#?\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(l);
    if (m) out.add(m[1]!);
  }
  return out;
}

export function undocumentedEnvFinding(
  used: Map<string, string>,
  documented: Set<string>,
  exampleFiles: string[],
): Finding | null {
  const missing = [...used.keys()].filter((k) => !documented.has(k) && !AMBIENT.test(k)).sort();
  if (missing.length === 0 || exampleFiles.length === 0) return null;
  return {
    fingerprint: `configuration/undocumented-env:${missing.join(',').slice(0, 200)}`,
    rule: 'configuration/undocumented-env',
    category: 'configuration',
    severity: 'low',
    confidence: 'high',
    title: `${missing.length} environment variable(s) read in code but missing from ${exampleFiles[0]}`,
    file: exampleFiles[0],
    evidence: missing
      .slice(0, 20)
      .map((k) => `${k} (${used.get(k)})`)
      .join(', '),
    rootCause:
      'New contributors and deployments cannot know these variables exist, so the app fails at runtime with missing configuration.',
    reproduction: `Compare variables read in code with ${exampleFiles.join(', ')}.`,
    suggestedRepair: `Document the variables in ${exampleFiles[0]} with placeholder values.`,
    autoRepairSafe: false,
    source: 'static-analysis',
    status: 'open',
  };
}
