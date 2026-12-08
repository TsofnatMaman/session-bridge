import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import config from "../gates/gates.config.mjs";
import { runGates } from "../gates/run.mjs";
import {
  layerBoundaries,
  manifestPermissions,
  noNetwork,
  noUnsafeCode,
  storageOwnership,
  syncGuard,
} from "../gates/rules/architecture.mjs";
import { duplicateExports } from "../gates/rules/misc.mjs";
import {
  cssClasses,
  cssTokens,
  domConstruction,
  noInlineStyles,
  popupIds,
} from "../gates/rules/ui.mjs";

/** Writes the given files to a temporary project and returns its root. */
function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gates-"));
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  return root;
}

const options = (name) => config.gates[name];
const messages = (violations) => violations.map((violation) => violation.message);

test("the real source passes every architecture gate", async () => {
  const results = await runGates({ root: process.cwd() });
  const failures = results
    .filter((result) => result.name !== "protected-files")
    .flatMap((result) => result.violations);
  assert.deepEqual(failures, []);
});

test("layer-boundaries: core cannot use chrome or import from platform", () => {
  const root = project({
    "src/core/a.js": 'import { x } from "../platform/b.js";\nexport const y = chrome.tabs;\n',
    "src/core/ok.js": "export const z = { chrome: 1 }.chrome;\n",
    "src/platform/b.js": 'import "../popup.js";\nexport const x = 1;\n',
  });
  const files = ["src/core/a.js", "src/core/ok.js", "src/platform/b.js"];
  const violations = layerBoundaries({ root, files, options: options("layer-boundaries") });

  assert.deepEqual(messages(violations), [
    "src/core must not import from src/platform",
    "src/core must not use `chrome`",
    "src/platform must not import from src/popup.js",
  ]);
});

test("storage-ownership: an area is only used by its owner", () => {
  const root = project({
    "src/platform/config.js": "chrome.storage.sync.get();\n",
    "src/popup.js": "chrome.storage.sync.set({});\nchrome.storage.managed.get();\n",
  });
  const files = ["src/platform/config.js", "src/popup.js"];
  const violations = storageOwnership({ root, files, options: options("storage-ownership") });

  assert.deepEqual(messages(violations), [
    "chrome.storage.sync may only be used in src/platform/config.js",
    "chrome.storage.managed is not an approved storage area",
  ]);
});

test("sync-guard: callers must be approved and call the cross-site check", () => {
  const guarded =
    'import { needsCrossSiteWarning } from "./core/urls.js";\nneedsCrossSiteWarning();\nsyncTabState();\n';
  const root = project({
    "src/popup.js": guarded,
    "src/background.js": "syncStoredState();\n",
    "src/other.js": guarded,
    "src/platform/cookie-store.js": "export function syncTabState() { syncStoredState(); }\n",
  });
  const files = [
    "src/popup.js",
    "src/background.js",
    "src/other.js",
    "src/platform/cookie-store.js",
  ];
  const violations = syncGuard({ root, files, options: options("sync-guard") });

  assert.equal(violations.length, 2);
  assert.match(violations[0].message, /Copies sessions without calling needsCrossSiteWarning/);
  assert.match(violations[1].message, /may only be called from/);
});

test("no-network: network access and remote code are rejected", () => {
  const root = project({
    "src/a.js":
      'fetch("https://x");\nnew WebSocket("wss://x");\nnavigator.sendBeacon("/x");\nimport("https://cdn.example/x.js");\n',
  });
  const violations = noNetwork({ root, files: ["src/a.js"], options: options("no-network") });
  assert.equal(violations.length, 4);
});

test("no-unsafe-code: dynamic code and HTML injection are rejected", () => {
  const root = project({
    "src/a.js":
      'eval("1");\nnew Function("1");\nsetTimeout("run()", 1);\nel.innerHTML = "x";\ndocument.write("x");\nsetTimeout(() => {}, 1);\n',
  });
  const violations = noUnsafeCode({
    root,
    files: ["src/a.js"],
    options: options("no-unsafe-code"),
  });
  assert.equal(violations.length, 5);
});

test("manifest-permissions: unused, undeclared and unapproved permissions fail", () => {
  const manifest = {
    permissions: ["tabs", "cookies", "history"],
    host_permissions: ["https://*.vercel.app/*", "<all_urls>"],
    optional_host_permissions: ["https://*/*", "http://*/*"],
    content_scripts: [],
  };
  const root = project({
    "src/manifest.json": JSON.stringify(manifest, null, 2),
    "src/a.js": "chrome.tabs.query({});\nchrome.storage.local.get();\n",
  });
  const violations = manifestPermissions({ root, options: options("manifest-permissions") });

  assert.deepEqual(messages(violations), [
    'Permission "history" is not approved',
    'chrome.storage is used but "storage" is not declared',
    'Permission "cookies" is declared but chrome.cookies is never used',
    "host_permissions differ from the approved list",
    'Manifest key "content_scripts" is not allowed',
  ]);
});

test("duplicate-exports: one exported name has one home", () => {
  const root = project({
    "src/a.js": "export function format() {}\nexport const keep = 1;\n",
    "src/b.js": "export const format = () => {};\n",
  });
  const files = ["src/a.js", "src/b.js"];
  const violations = duplicateExports({ root, files, options: options("duplicate-exports") });

  assert.equal(violations.length, 2);
  assert.match(violations[0].message, /"format" is exported from more than one place/);
});

test("css-tokens: colors are allowed only in the tokens block", () => {
  const root = project({
    "src/a.css": `:root { --ink: #fff; --glass: rgba(0, 0, 0, 0.5); }
      /* color: #123456; in a comment is fine */
      .a { color: var(--ink); background: #abc; border: 1px solid red; }
      #main { color: var(--glass); }
      .b { box-shadow: 0 0 1px rgba(1, 2, 3, 0.4); }`,
  });
  const violations = cssTokens({ root, files: ["src/a.css"], options: options("css-tokens") });

  assert.deepEqual(messages(violations), [
    'Color literal "#abc" outside the tokens block',
    'Color literal "red" outside the tokens block',
    'Color literal "rgba(…)" outside the tokens block',
  ]);
  assert.deepEqual(
    violations.map((violation) => violation.line),
    [3, 3, 5],
  );
});

test("no-inline-styles: HTML and script cannot style elements directly", () => {
  const root = project({
    "src/a.html": '<p style="color: red">x</p>\n<style>p {}</style>',
    "src/a.js": 'el.style.color = "x";\nel.setAttribute("style", "x");\nel.hidden = true;\n',
  });
  const files = ["src/a.html", "src/a.js"];
  const violations = noInlineStyles({ root, files, options: options("no-inline-styles") });

  assert.equal(violations.length, 4);
});

test("dom-construction: only approved elements can be created", () => {
  const root = project({
    "src/a.js":
      'document.createElement("option");\ndocument.createElement("div");\ndocument.createElement(tag);\n',
  });
  const violations = domConstruction({
    root,
    files: ["src/a.js"],
    options: options("dom-construction"),
  });

  assert.deepEqual(messages(violations), [
    "Creating <div> in script is not approved",
    "Creating an element from a variable in script is not approved",
  ]);
});

test("popup-ids: script and HTML agree, and aria references count as use", () => {
  const root = project({
    "src/popup.html":
      '<h2 id="title"></h2><section aria-labelledby="title"></section><input id="a"><input id="a"><input id="orphan">',
    "src/popup.js": 'const elementIds = ["a", "missing"];\n',
  });
  const violations = popupIds({ root, options: { ...options("popup-ids"), htmlOnly: [] } });

  assert.deepEqual(messages(violations), [
    'Duplicate id "a"',
    '"missing" is looked up but src/popup.html has no such id',
    'id "orphan" is never used by src/popup.js',
  ]);
});

test("css-classes: used and styled classes match", () => {
  const root = project({
    "src/popup.html": '<div class="card unstyled"></div>',
    "src/popup.css":
      ".card { margin: 0.5em; }\n@media (width < 10px) {\n  .dead { color: var(--x); }\n}\n",
  });
  const violations = cssClasses({
    root,
    options: { ...options("css-classes"), dynamicClasses: [] },
  });

  assert.deepEqual(messages(violations), [
    'Class "unstyled" is used but never styled',
    'Class "dead" is styled but never used',
  ]);
});
