#!/usr/bin/env node
// Claude Code Stop hook: the agent can't finish while gates fail.
// After MAX_BLOCKS consecutive blocks it lets go with a warning, so a session never loops forever.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const MAX_BLOCKS = 3;
const input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
process.chdir(root);

const { runGates } = await import(pathToFileURL(path.join(root, "gates", "run.mjs")).href);
const violations = (await runGates({ root })).flatMap((r) => r.violations);
const counter = path.join(os.tmpdir(), `gates-stop-${input.session_id ?? "default"}.json`);

if (!violations.length) {
  fs.rmSync(counter, { force: true });
  process.exit(0);
}

const blocks = fs.existsSync(counter) ? JSON.parse(fs.readFileSync(counter, "utf8")).blocks : 0;
if (blocks >= MAX_BLOCKS) {
  fs.rmSync(counter, { force: true });
  process.stdout.write(
    JSON.stringify({
      systemMessage: `⚠️ Gates still fail (${violations.length} violations) after ${MAX_BLOCKS} rounds. The work is not done.`,
    }),
  );
  process.exit(0);
}

fs.writeFileSync(counter, JSON.stringify({ blocks: blocks + 1 }));
const list = violations
  .slice(0, 25)
  .map((v) => `- [${v.rule}] ${v.file}:${v.line} ${v.message}${v.hint ? ` (${v.hint})` : ""}`)
  .join("\n");
process.stdout.write(
  JSON.stringify({
    decision: "block",
    reason: `Gates failed (${violations.length} violations). Fix the code, not the gates, then run npm run gates:\n${list}`,
  }),
);
