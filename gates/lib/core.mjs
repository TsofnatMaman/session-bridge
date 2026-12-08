import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

// Use the project's own TypeScript so the gates parse code exactly like the compiler.
const require = createRequire(path.join(process.cwd(), "package.json"));
export const ts = require("typescript");

/* Globs: **, *, ?, {a,b} */

export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const slash = glob[i + 2] === "/";
        re += slash ? "(?:.*/)?" : ".*";
        i += slash ? 2 : 1;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      re +=
        "(?:" +
        glob
          .slice(i + 1, end)
          .split(",")
          .map(escape)
          .join("|") +
        ")";
      i = end;
    } else re += escape(c);
  }
  return new RegExp("^" + re + "$");
}
const escape = (s) => s.replace(/[.+^$()|[\]\\]/g, "\\$&");

export function matcher(globs = []) {
  const res = [].concat(globs).map(globToRegExp);
  return (rel) => res.some((r) => r.test(rel));
}

const SKIP_ANYWHERE = new Set(["node_modules", ".git", ".next"]);
const SKIP_AT_ROOT = new Set(["dist", "build", "out", "coverage"]); // a nested src/build/ is still scanned

/** Files under root matching include and not exclude, as POSIX paths relative to root. */
export function findFiles(root, include, exclude = []) {
  const inc = matcher(include);
  const exc = matcher(exclude);
  const out = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      const rel = path.relative(root, abs).split(path.sep).join("/");
      if (e.isDirectory()) {
        if (!SKIP_ANYWHERE.has(e.name) && !(dir === root && SKIP_AT_ROOT.has(e.name))) walk(abs);
      } else if (e.isFile() && inc(rel) && !exc(rel)) out.push(rel);
    }
  })(root);
  return out.sort();
}

export const isInside = (rel, dir) => rel === dir || rel.startsWith(dir.replace(/\/$/, "") + "/");

export const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

/* AST */

const cache = new Map();
const SCRIPT_KINDS = {
  ".tsx": ts.ScriptKind.TSX,
  ".jsx": ts.ScriptKind.JSX,
  ".ts": ts.ScriptKind.TS,
  ".js": ts.ScriptKind.JS,
  ".mjs": ts.ScriptKind.JS,
  ".cjs": ts.ScriptKind.JS,
};

export function parse(root, rel) {
  const key = `${root}\u0000${rel}`;
  if (cache.has(key)) return cache.get(key);
  const text = fs.readFileSync(path.join(root, rel), "utf8");
  const kind = SCRIPT_KINDS[path.extname(rel)] ?? ts.ScriptKind.TS;
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, kind);
  cache.set(key, sf);
  return sf;
}

export function walk(node, visit) {
  visit(node);
  ts.forEachChild(node, (n) => walk(n, visit));
}

export const lineOf = (sf, node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

/** Every literal string piece inside a node (string literals and template literal text). */
export function stringsIn(node) {
  const out = [];
  walk(node, (n) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n))
      out.push({ node: n, text: n.text });
    else if (ts.isTemplateExpression(n)) {
      out.push({ node: n.head, text: n.head.text });
      for (const s of n.templateSpans) out.push({ node: s.literal, text: s.literal.text });
    }
  });
  return out;
}

export const isExported = (node) =>
  !!node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

/** Strips await, parentheses, `!`, `as` and `satisfies`. */
export function unwrap(expr) {
  while (
    expr &&
    (ts.isAwaitExpression(expr) ||
      ts.isParenthesizedExpression(expr) ||
      ts.isNonNullExpression(expr) ||
      ts.isAsExpression(expr) ||
      ts.isSatisfiesExpression(expr) ||
      ts.isTypeAssertionExpression(expr))
  )
    expr = expr.expression;
  return expr;
}

/** Name of the called function: foo(), await foo(), obj.foo() → "foo". */
export function calleeName(expr) {
  expr = unwrap(expr);
  if (!expr || !ts.isCallExpression(expr)) return null;
  const c = expr.expression;
  if (ts.isIdentifier(c)) return c.text;
  if (ts.isPropertyAccessExpression(c)) return c.name.text;
  return null;
}

/* Reporting */

export class Report {
  constructor(rule) {
    this.rule = rule;
    this.violations = [];
  }
  add(file, line, message, hint) {
    this.violations.push({ rule: this.rule, file, line, message, hint });
  }
}

/** Exceptions live in the protected config, each with a mandatory reason. */
export function exceptionFilter(exceptions = []) {
  const list = exceptions.map((e) => {
    if (!e.rule || !e.file) throw new ConfigError("every exception needs `rule` and `file`");
    if (!e.reason || e.reason.trim().length < 10)
      throw new ConfigError(`exception for ${e.file} needs a real reason`);
    return { ...e, match: matcher(e.file) };
  });
  return (v) => !list.some((e) => e.rule === v.rule && e.match(v.file));
}

export class ConfigError extends Error {}
