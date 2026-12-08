// duplicate-exports  One exported name, one home.
// protected-files    Gates, approved list and tokens are locked by hash; changes need `npm run gates:approve`.

import fs from "node:fs";
import path from "node:path";
import { parse, lineOf, ts, Report, isExported, sha256, findFiles } from "../lib/core.mjs";

export function duplicateExports({ root, files, options }) {
  const r = new Report("duplicate-exports");
  const ignore = new Set(options.ignoreNames ?? []);
  const where = new Map();
  for (const file of files) {
    const sf = parse(root, file);
    for (const st of sf.statements) {
      if (!isExported(st) || st.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword))
        continue;
      const names = [];
      if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name)
        names.push(st.name.text);
      if (ts.isVariableStatement(st))
        for (const d of st.declarationList.declarations)
          if (ts.isIdentifier(d.name)) names.push(d.name.text);
      for (const n of names) {
        if (ignore.has(n)) continue;
        if (!where.has(n)) where.set(n, []);
        where.get(n).push({ file, line: lineOf(sf, st) });
      }
    }
  }
  for (const [name, locs] of where)
    if (locs.length > 1)
      for (const l of locs)
        r.add(
          l.file,
          l.line,
          `"${name}" is exported from more than one place`,
          `Also in: ${locs
            .filter((x) => x !== l)
            .map((x) => x.file)
            .join(", ")}. Reuse it.`,
        );
  return r.violations;
}

export function protectedFiles({ root, options }) {
  const r = new Report("protected-files");
  const lockPath = path.join(root, options.lockFile);
  const lock = fs.existsSync(lockPath)
    ? (JSON.parse(fs.readFileSync(lockPath, "utf8")).files ?? {})
    : {};
  const current = hashProtected(root, options.files);
  const approve = "A human must run: npm run gates:approve";
  for (const [file, hash] of Object.entries(current)) {
    if (!lock[file]) r.add(file, 1, "New protected file is not approved", approve);
    else if (lock[file] !== hash)
      r.add(file, 1, "Protected file changed without approval", approve);
  }
  for (const file of Object.keys(lock))
    if (!current[file]) r.add(file, 1, "Protected file was deleted", approve);
  return r.violations;
}

export function hashProtected(root, globs) {
  const out = {};
  for (const f of findFiles(root, globs))
    out[f] = sha256(fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n"));
  return out;
}
