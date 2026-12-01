import ts from 'typescript';
import { stripPython } from './imports';

/**
 * Symbol-level facts. JS/TS use the TypeScript AST (exact for syntax, no type checking); Python uses a line
 * scanner for `def`/`class` only. Nothing here claims semantic understanding: effects are categories of
 * calls seen in the function body, not proven behaviour.
 */
export type Effect = 'filesystem' | 'network' | 'database' | 'process' | 'env' | 'logging';

export interface FunctionInfo {
  name: string;
  kind: 'function' | 'method' | 'arrow' | 'class';
  file: string;
  line: number;
  params: string[];
  async: boolean;
  exported: boolean;
  calls: string[];
  throws: boolean;
  effects: Effect[];
  parser: 'typescript-ast' | 'line-scanner';
}

export interface NamedImport {
  spec: string;
  names: string[];
  line: number;
}

export interface FileSymbols {
  file: string;
  exports: string[];
  /** `export * from` present: the export list is incomplete. */
  star: boolean;
  /** CommonJS exports seen (`module.exports`, `exports.x`): named-import checks do not apply. */
  cjs: boolean;
  namedImports: NamedImport[];
  functions: FunctionInfo[];
  fetches: { url: string; dynamic: boolean; line: number }[];
  prismaModels: { model: string; line: number }[];
}

const EFFECT_RULES: [RegExp, Effect][] = [
  [/^(?:fs|fsp|promises)\.|readFile|writeFile|createReadStream|createWriteStream|mkdir|unlink/, 'filesystem'],
  [/^(?:fetch|axios(?:\.\w+)?|got|request|https?\.(?:get|request))$|\.fetch$/, 'network'],
  [/^prisma\.|\$queryRaw|\$executeRaw|\.query$|\.execute$|^mongoose\.|\.findOne$|\.insertOne$/, 'database'],
  [/^(?:exec|execSync|spawn|spawnSync|execFile|fork)$|child_process/, 'process'],
  [/^console\./, 'logging'],
];

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/.test(file)) return ts.ScriptKind.TSX;
  if (/\.jsx$/.test(file)) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(file)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function hasModifier(n: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(n) ? (ts.getModifiers(n) ?? []).some((m) => m.kind === kind) : false;
}

function calleeText(e: ts.Expression): string {
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) {
    const left = calleeText(e.expression);
    return left ? `${left}.${e.name.text}` : e.name.text;
  }
  if (ts.isCallExpression(e)) return calleeText(e.expression);
  return '';
}

function literalUrl(arg: ts.Expression | undefined): { url: string; dynamic: boolean } | null {
  if (!arg) return null;
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))
    return { url: arg.text, dynamic: false };
  if (ts.isTemplateExpression(arg)) return { url: arg.head.text, dynamic: true };
  return null;
}

/** JS/TS symbols from the TypeScript AST. Throws nothing: unparsable input yields what the parser recovered. */
export function jsSymbols(file: string, text: string): FileSymbols {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  const out: FileSymbols = {
    file,
    exports: [],
    star: false,
    cjs: false,
    namedImports: [],
    functions: [],
    fetches: [],
    prismaModels: [],
  };
  const line = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const exportName = (n: string) => {
    if (!out.exports.includes(n)) out.exports.push(n);
  };

  const describe = (
    name: string,
    kind: FunctionInfo['kind'],
    fn: ts.SignatureDeclaration,
    exported: boolean,
  ) => {
    const calls = new Set<string>();
    let throws = false;
    let env = false;
    const body = (fn as { body?: ts.Node }).body;
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n)) {
        const c = calleeText(n.expression);
        if (c && calls.size < 25) calls.add(c.slice(0, 60));
      } else if (ts.isThrowStatement(n)) throws = true;
      else if (ts.isPropertyAccessExpression(n) && n.getText(sf) === 'process.env') env = true;
      // Nested functions are described separately.
      if (
        n !== body &&
        (ts.isFunctionDeclaration(n) ||
          ts.isFunctionExpression(n) ||
          ts.isArrowFunction(n) ||
          ts.isMethodDeclaration(n))
      )
        return;
      ts.forEachChild(n, visit);
    };
    if (body) visit(body);
    const effects = new Set<Effect>();
    for (const c of calls) for (const [re, e] of EFFECT_RULES) if (re.test(c)) effects.add(e);
    if (env) effects.add('env');
    out.functions.push({
      name,
      kind,
      file,
      line: line(fn),
      params: fn.parameters.map((p) => p.name.getText(sf).slice(0, 40)),
      async: hasModifier(fn, ts.SyntaxKind.AsyncKeyword),
      exported,
      calls: [...calls],
      throws,
      effects: [...effects].sort(),
      parser: 'typescript-ast',
    });
  };

  const walk = (n: ts.Node, cls: string | null) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const spec = n.moduleSpecifier.text;
      const names: string[] = [];
      const clause = n.importClause;
      if (clause?.name) names.push('default');
      const nb = clause?.namedBindings;
      if (nb && ts.isNamedImports(nb))
        for (const el of nb.elements) names.push((el.propertyName ?? el.name).text);
      if (names.length) out.namedImports.push({ spec, names, line: line(n) });
    } else if (ts.isExportDeclaration(n)) {
      if (!n.exportClause) out.star = true;
      else if (ts.isNamedExports(n.exportClause))
        for (const el of n.exportClause.elements) exportName(el.name.text);
      else if (ts.isNamespaceExport(n.exportClause)) exportName(n.exportClause.name.text);
    } else if (ts.isExportAssignment(n)) {
      if (n.isExportEquals) out.cjs = true;
      else exportName('default');
    } else if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      /^(?:module\.exports|exports\.\w+|module\.exports\.\w+)$/.test(n.left.getText(sf))
    ) {
      out.cjs = true;
    } else if (ts.isCallExpression(n)) {
      const c = calleeText(n.expression);
      if (/^(?:fetch|axios\.(?:get|post|put|patch|delete))$/.test(c)) {
        const u = literalUrl(n.arguments[0]);
        if (u && out.fetches.length < 200) out.fetches.push({ ...u, line: line(n) });
      }
      const m = /^prisma\.([A-Za-z_]\w*)\.\w+$/.exec(c);
      if (m && !m[1]!.startsWith('$') && out.prismaModels.length < 300)
        out.prismaModels.push({ model: m[1]!, line: line(n) });
    }

    const exported = hasModifier(n, ts.SyntaxKind.ExportKeyword);
    const isDefault = hasModifier(n, ts.SyntaxKind.DefaultKeyword);
    if (ts.isFunctionDeclaration(n)) {
      const name = n.name?.text ?? 'default';
      if (exported) exportName(isDefault ? 'default' : name);
      if (out.functions.length < 400) describe(name, 'function', n, exported);
    } else if (ts.isClassDeclaration(n)) {
      const name = n.name?.text ?? 'default';
      if (exported) exportName(isDefault ? 'default' : name);
      out.functions.push({
        name,
        kind: 'class',
        file,
        line: line(n),
        params: [],
        async: false,
        exported,
        calls: [],
        throws: false,
        effects: [],
        parser: 'typescript-ast',
      });
      for (const m of n.members)
        if (ts.isMethodDeclaration(m) && out.functions.length < 400)
          describe(`${name}.${m.name.getText(sf)}`, 'method', m, exported);
      return;
    } else if (ts.isVariableStatement(n)) {
      for (const d of n.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        if (exported) exportName(d.name.text);
        const init = d.initializer;
        if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && out.functions.length < 400)
          describe(d.name.text, 'arrow', init, exported);
      }
    } else if (
      (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n) || ts.isEnumDeclaration(n)) &&
      exported
    ) {
      exportName(n.name.text);
    } else if (ts.isModuleDeclaration(n) && exported && ts.isIdentifier(n.name)) {
      exportName(n.name.text);
    }
    ts.forEachChild(n, (c) => walk(c, cls));
  };
  walk(sf, null);
  return out;
}

/** Python `def`/`class` from a comment/docstring-stripped line scan (signatures on one line only). */
export function pySymbols(file: string, text: string): FunctionInfo[] {
  const out: FunctionInfo[] = [];
  const lines = stripPython(text).split('\n');
  let cls: { name: string; indent: number } | null = null;
  for (let i = 0; i < lines.length && out.length < 400; i++) {
    const l = lines[i]!;
    const c = /^(\s*)class\s+([A-Za-z_]\w*)/.exec(l);
    if (c) {
      cls = { name: c[2]!, indent: c[1]!.length };
      out.push({
        name: c[2]!,
        kind: 'class',
        file,
        line: i + 1,
        params: [],
        async: false,
        exported: !c[2]!.startsWith('_'),
        calls: [],
        throws: false,
        effects: [],
        parser: 'line-scanner',
      });
      continue;
    }
    const m = /^(\s*)(async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/.exec(l);
    if (!m) continue;
    const indent = m[1]!.length;
    if (cls && indent <= cls.indent) cls = null;
    const method = cls !== null && indent > cls.indent;
    out.push({
      name: method ? `${cls!.name}.${m[3]}` : m[3]!,
      kind: method ? 'method' : 'function',
      file,
      line: i + 1,
      params: m[4]!
        .split(',')
        .map((p) => p.trim().split(/[:=]/)[0]!.trim())
        .filter((p) => p && p !== 'self' && p !== 'cls'),
      async: !!m[2],
      exported: !m[3]!.startsWith('_'),
      calls: [],
      throws: false,
      effects: [],
      parser: 'line-scanner',
    });
  }
  return out;
}

/** Does the URL path (from a fetch call) match any of the Next.js route paths? `[x]` = one segment, `[...x]` = rest. */
export function matchesRoute(url: string, dynamic: boolean, routes: string[]): boolean {
  const path = url.split(/[?#]/)[0]!.replace(/\/+$/, '') || '/';
  const segs = path.split('/').filter(Boolean);
  return routes.some((r) => {
    const rs = r.split('/').filter(Boolean);
    for (let i = 0; i < rs.length; i++) {
      const s = rs[i]!;
      if (/^\[\[?\.\.\./.test(s)) return true;
      if (i >= segs.length) return dynamic || /^\[\[/.test(s);
      if (/^\[.*\]$/.test(s)) continue;
      if (s !== segs[i]) return dynamic && i === segs.length - 1 && s.startsWith(segs[i]!);
    }
    return segs.length === rs.length || (dynamic && segs.length <= rs.length);
  });
}
