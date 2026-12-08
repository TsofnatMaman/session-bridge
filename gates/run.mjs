#!/usr/bin/env node
// Runs every enabled gate from gates/gates.config.mjs.
//   node gates/run.mjs [--only a,b] [--json]
// Exit codes: 0 pass, 1 violations, 2 configuration error.

import path from "node:path";
import { pathToFileURL } from "node:url";
import { findFiles, exceptionFilter, ConfigError } from "./lib/core.mjs";
import {
  layerBoundaries,
  manifestPermissions,
  noNetwork,
  noUnsafeCode,
  storageOwnership,
  syncGuard,
} from "./rules/architecture.mjs";
import { duplicateExports, protectedFiles } from "./rules/misc.mjs";
import { cssClasses, cssTokens, domConstruction, noInlineStyles, popupIds } from "./rules/ui.mjs";

const RULES = {
  "protected-files": protectedFiles,
  "layer-boundaries": layerBoundaries,
  "storage-ownership": storageOwnership,
  "sync-guard": syncGuard,
  "no-network": noNetwork,
  "no-unsafe-code": noUnsafeCode,
  "manifest-permissions": manifestPermissions,
  "css-tokens": cssTokens,
  "no-inline-styles": noInlineStyles,
  "dom-construction": domConstruction,
  "popup-ids": popupIds,
  "css-classes": cssClasses,
  "duplicate-exports": duplicateExports,
};

export async function runGates({ root = process.cwd(), only } = {}) {
  const url = pathToFileURL(path.join(root, "gates", "gates.config.mjs")).href;
  const config = (await import(`${url}?t=${Date.now()}`)).default;
  const keep = exceptionFilter(config.exceptions);
  const results = [];
  const unknown = (only ?? []).filter((n) => !(n in (config.gates ?? {})));
  if (unknown.length) throw new ConfigError(`--only: unknown gate "${unknown.join(", ")}"`);

  for (const [name, opts] of Object.entries(config.gates ?? {})) {
    if (opts === false || opts?.enabled === false) continue;
    if (only && !only.includes(name)) continue;
    const rule = RULES[name];
    if (!rule) throw new ConfigError(`unknown gate "${name}"`);

    const options = { ...config.shared, ...opts };
    const files = findFiles(root, options.files ?? config.include, [
      ...(config.exclude ?? []),
      ...(options.exclude ?? []),
    ]);
    const started = Date.now();
    // A gate that checks nothing must not pass silently.
    const violations = files.length
      ? rule({ root, files, options }).filter(keep)
      : [
          {
            rule: name,
            file: "gates/gates.config.mjs",
            line: 1,
            message: `Gate "${name}" matched no files`,
            hint: "Fix its `files` globs, or set the gate to false if it doesn't apply.",
          },
        ];
    results.push({ name, files: files.length, violations, ms: Date.now() - started });
  }
  return results;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const onlyArg =
    args.find((a) => a.startsWith("--only="))?.slice(7) ??
    (args.includes("--only") ? args[args.indexOf("--only") + 1] : undefined);

  let results;
  try {
    results = await runGates({ only: onlyArg?.split(",") });
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    console.error(`Configuration error: ${e.message}`);
    process.exit(2);
  }
  const total = results.reduce((s, r) => s + r.violations.length, 0);

  if (args.includes("--json")) {
    console.log(JSON.stringify({ ok: total === 0, results }, null, 2));
  } else {
    const [red, green, dim, bold, reset] = [
      "\x1b[31m",
      "\x1b[32m",
      "\x1b[2m",
      "\x1b[1m",
      "\x1b[0m",
    ];
    for (const r of results.filter((r) => r.violations.length)) {
      console.log(`\n${bold}${red}✗ ${r.name}${reset} ${dim}(${r.violations.length})${reset}`);
      for (const v of r.violations) {
        console.log(`  ${v.file}:${v.line}  ${v.message}`);
        if (v.hint) console.log(`  ${dim}↳ ${v.hint}${reset}`);
      }
    }
    console.log(`\n${bold}Gates${reset}`);
    for (const r of results) {
      const mark = r.violations.length ? `${red}✗` : `${green}✓`;
      const count = r.violations.length ? `  ${red}${r.violations.length} violations${reset}` : "";
      console.log(
        `  ${mark}${reset} ${r.name.padEnd(20)} ${dim}${r.files} files, ${r.ms}ms${reset}${count}`,
      );
    }
    console.log(
      total
        ? `\n${red}${bold}${total} violations. Fix the code, not the gates.${reset}`
        : `\n${green}${bold}All gates passed.${reset}`,
    );
  }
  process.exitCode = total ? 1 : 0;
}
