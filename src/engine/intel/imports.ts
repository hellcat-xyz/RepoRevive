import ts from 'typescript';

/** One import found in a source file. `spec` is the raw specifier (language specific). */
export interface ImportSpec {
  spec: string;
  line: number;
}

function lineAt(text: string, pos: number): number {
  let line = 1;
  for (let i = 0; i < pos && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/**
 * Replace comments with spaces (newlines kept) in C-like code. String and char literals are kept as-is so
 * import paths survive. Used for Go, Rust, Java/Kotlin and the line-based rules.
 */
export function stripCComments(text: string, opts: { backtick?: boolean } = {}): string {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i]!;
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      while (i < n && text[i] !== '\n') {
        out += ' ';
        i++;
      }
    } else if (c === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
        out += text[i] === '\n' ? '\n' : ' ';
        i++;
      }
      if (i < n) {
        out += '  ';
        i += 2;
      }
    } else if (c === '"' || c === "'" || (opts.backtick && c === '`')) {
      const q = c;
      out += c;
      i++;
      while (i < n && text[i] !== q) {
        if (text[i] === '\\' && i + 1 < n) {
          out += text[i]! + text[i + 1]!;
          i += 2;
          continue;
        }
        if (text[i] === '\n' && q !== '`') break;
        out += text[i]!;
        i++;
      }
      if (i < n && text[i] === q) {
        out += q;
        i++;
      }
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Remove Python comments and triple-quoted strings (newlines kept). */
export function stripPython(text: string): string {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i]!;
    if (c === '#') {
      while (i < n && text[i] !== '\n') {
        out += ' ';
        i++;
      }
    } else if ((c === '"' || c === "'") && text[i + 1] === c && text[i + 2] === c) {
      const q = c.repeat(3);
      out += '   ';
      i += 3;
      while (i < n && text.slice(i, i + 3) !== q) {
        out += text[i] === '\n' ? '\n' : ' ';
        i++;
      }
      if (i < n) {
        out += '   ';
        i += 3;
      }
    } else if (c === '"' || c === "'") {
      out += c;
      i++;
      while (i < n && text[i] !== c && text[i] !== '\n') {
        if (text[i] === '\\' && i + 1 < n) {
          out += text[i]! + text[i + 1]!;
          i += 2;
          continue;
        }
        out += text[i]!;
        i++;
      }
      if (i < n && text[i] === c) {
        out += c;
        i++;
      }
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

function jsImports(text: string): ImportSpec[] {
  const info = ts.preProcessFile(text, true, true);
  return info.importedFiles.map((f) => ({ spec: f.fileName, line: lineAt(text, f.pos) }));
}

function scriptBlocks(text: string): string {
  // Keep line numbers: blank out everything outside <script> blocks.
  let out = '';
  let last = 0;
  for (const m of text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
    const start = m.index! + m[0].indexOf('>') + 1;
    out += text.slice(last, start).replace(/[^\n]/g, ' ');
    out += m[1]!;
    last = start + m[1]!.length;
  }
  return out + text.slice(last).replace(/[^\n]/g, ' ');
}

/** Python: `import a.b`, `from .x import y`. Relative imports keep their dots: `.x`, `..`, `.:y` for `from . import y`. */
function pyImports(text: string): ImportSpec[] {
  const clean = stripPython(text);
  const out: ImportSpec[] = [];
  const lines = clean.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    let m = /^\s*import\s+(.+)$/.exec(l);
    if (m) {
      for (const part of m[1]!.split(',')) {
        const name = part
          .trim()
          .split(/\s+as\s+/)[0]!
          .trim();
        if (/^[A-Za-z_][\w.]*$/.test(name)) out.push({ spec: name, line: i + 1 });
      }
      continue;
    }
    m = /^\s*from\s+(\.*)([\w.]*)\s+import\s+(.*)$/.exec(l);
    if (!m) continue;
    const dots = m[1]!;
    const mod = m[2]!;
    let names = m[3]!;
    if (names.trim().startsWith('(') && !names.includes(')')) {
      let j = i + 1;
      while (j < lines.length && !lines[j]!.includes(')')) names += ' ' + lines[j++]!;
      if (j < lines.length) names += ' ' + lines[j]!;
    }
    if (mod) out.push({ spec: dots + mod, line: i + 1 });
    if (dots && !mod) {
      for (const part of names.replace(/[()]/g, '').split(',')) {
        const name = part
          .trim()
          .split(/\s+as\s+/)[0]!
          .trim();
        if (/^[A-Za-z_]\w*$/.test(name)) out.push({ spec: `${dots}:${name}`, line: i + 1 });
      }
    }
  }
  return out;
}

function goImports(text: string): ImportSpec[] {
  const clean = stripCComments(text, { backtick: true });
  const out: ImportSpec[] = [];
  const lines = clean.split('\n');
  let inBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!.trim();
    if (inBlock) {
      if (l.startsWith(')')) {
        inBlock = false;
        continue;
      }
      const m = /^(?:[\w.]+\s+)?"([^"]+)"/.exec(l);
      if (m) out.push({ spec: m[1]!, line: i + 1 });
      continue;
    }
    if (/^import\s*\($/.test(l)) {
      inBlock = true;
      continue;
    }
    const m = /^import\s+(?:[\w.]+\s+)?"([^"]+)"/.exec(l);
    if (m) out.push({ spec: m[1]!, line: i + 1 });
  }
  return out;
}

/** Rust: `mod:x` for `mod x;`, `crate:a/b` for `use crate::a::b`, `super:x`, `self:x`. */
function rustImports(text: string): ImportSpec[] {
  const clean = stripCComments(text);
  const out: ImportSpec[] = [];
  const lines = clean.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    let m = /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\s*;/.exec(l);
    if (m) {
      out.push({ spec: `mod:${m[1]}`, line: i + 1 });
      continue;
    }
    m = /^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+(crate|super|self)::([A-Za-z_][\w:]*)/.exec(l);
    if (m) out.push({ spec: `${m[1]}:${m[2]!.split('::').filter(Boolean).join('/')}`, line: i + 1 });
  }
  return out;
}

function javaImports(text: string): ImportSpec[] {
  const clean = stripCComments(text);
  const out: ImportSpec[] = [];
  const lines = clean.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*import\s+(?:static\s+)?([\w.]+)(?:\.\*)?\s*;?\s*$/.exec(lines[i]!);
    if (m) out.push({ spec: m[1]!, line: i + 1 });
  }
  return out;
}

export function extractImports(language: string, path: string, text: string): ImportSpec[] {
  switch (language) {
    case 'JavaScript':
    case 'TypeScript':
      return jsImports(text);
    case 'Vue':
    case 'Svelte':
      return jsImports(scriptBlocks(text));
    case 'Python':
      return pyImports(text);
    case 'Go':
      return goImports(text);
    case 'Rust':
      return rustImports(text);
    case 'Java':
    case 'Kotlin':
      return path.endsWith('.java') || path.endsWith('.kt') ? javaImports(text) : [];
    default:
      return [];
  }
}
