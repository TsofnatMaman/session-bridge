#!/usr/bin/env node
// Claude Code PreToolUse hook: any attempt to change a protected file asks the human first.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
const { globToRegExp } = await import(
  pathToFileURL(path.join(root, "gates", "lib", "core.mjs")).href
);

let globs = ["gates/**"]; // fallback if the config can't be loaded
let lockFile = "gates/approved.lock.json";
try {
  const config = (await import(pathToFileURL(path.join(root, "gates", "gates.config.mjs")).href))
    .default;
  ({ files: globs, lockFile } = config.gates["protected-files"]);
} catch {
  // Keep the fallback globs: a broken config must not disable protection.
}

const patterns = [...globs, lockFile, ".claude/settings.json", ".claude/settings.local.json"].map(
  globToRegExp,
);
const isProtected = (p) => {
  if (!p) return false;
  const rel = path.relative(root, path.resolve(root, p)).split(path.sep).join("/");
  return patterns.some((r) => r.test(rel));
};

const ask = (reason) => {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: reason,
      },
    }),
  );
  process.exit(0);
};

const tool = input.tool_name ?? "";
const args = input.tool_input ?? {};

if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(tool)) {
  const target = args.file_path ?? args.notebook_path;
  if (isProtected(target))
    ask(
      `🔒 ${target} is protected (gates, approved components, tokens). Changing it needs your approval.`,
    );
}

if (tool === "Bash") {
  const cmd = String(args.command ?? "");
  if (/gates[\\/]approve\.mjs|gates:approve/.test(cmd))
    ask("🔒 The agent is trying to run the approval script. Only you should approve.");

  // Running the gates is read-only: `npm run gates 2>&1 | tail`, `node gates/run.mjs --json > out.json`.
  const rest = cmd.replace(/\bnpm\s+run\s+gates\b(?!:)|\bnode\s+(?:\.\/)?gates\/run\.mjs\b/g, " ");

  // Redirects: only the target matters (2>&1 and > /tmp/x are fine).
  const redirected = [...rest.matchAll(/\d?>>?\|?\s*(?!&)([^\s;&|()<>]+)/g)]
    .map((m) => m[1])
    .filter(isProtected);
  if (redirected.length)
    ask(
      `🔒 This command writes to protected files (${redirected.join(", ")}). It needs your approval.`,
    );

  const writes =
    /(\btee\b|\bsed\b[^|]*\s-i|\bperl\b[^|]*\s-i|\bmv\b|\bcp\b|\brm\b|\btruncate\b|\bln\b|\bchmod\b|\bgit\s+(checkout|restore|reset|stash|apply|mv|rm)|\bpython3?\b|\bnode\b\s+(-e|--eval|-p)|\bdd\b)/.test(
      rest,
    );
  const named = rest.split(/[\s'"`;|&()<>=]+/).filter((tok) => tok && isProtected(tok));
  const nearby =
    /\bgates\b|manifest\.json|tokens\.css|approved\.lock|\.claude\/|AGENTS\.md|CLAUDE\.md|CODEOWNERS/.test(
      rest,
    );
  if (writes && (named.length || nearby))
    ask(
      `🔒 This command may change protected files${named.length ? ` (${named.join(", ")})` : ""}. It needs your approval.`,
    );
}

process.exit(0);
