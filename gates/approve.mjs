#!/usr/bin/env node
// Human-only: records the current hashes of protected files in the lock file.
// Refuses to run without an interactive terminal, so agents and scripts can't approve their own changes.

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { hashProtected } from "./rules/misc.mjs";

const root = process.cwd();
const config = (await import(pathToFileURL(path.join(root, "gates", "gates.config.mjs")).href))
  .default;
const { files, lockFile } = config.gates["protected-files"];
const lockPath = path.join(root, lockFile);
const old = fs.existsSync(lockPath)
  ? (JSON.parse(fs.readFileSync(lockPath, "utf8")).files ?? {})
  : {};
const now = hashProtected(root, files);

const changes = [
  ...Object.keys(now)
    .filter((f) => !old[f])
    .map((f) => `  + ${f}`),
  ...Object.keys(now)
    .filter((f) => old[f] && old[f] !== now[f])
    .map((f) => `  ~ ${f}`),
  ...Object.keys(old)
    .filter((f) => !now[f])
    .map((f) => `  - ${f}`),
];

if (!changes.length) {
  console.log("No changes to protected files.");
  process.exit(0);
}
if (!process.stdin.isTTY) {
  console.error(
    "Approval needs an interactive terminal: only a human can approve protected-file changes.",
  );
  process.exit(1);
}

console.log(
  `Protected files changed:\n${changes.join("\n")}\n\nReview them first (e.g. git diff).`,
);
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const answer = (await rl.question('Type "approve" to accept: ')).trim();
rl.close();
if (answer !== "approve") {
  console.log("Not approved. Nothing changed.");
  process.exit(1);
}
fs.writeFileSync(
  lockPath,
  JSON.stringify({ approvedAt: new Date().toISOString(), files: now }, null, 2) + "\n",
);
console.log(`Approved. ${lockFile} updated.`);
