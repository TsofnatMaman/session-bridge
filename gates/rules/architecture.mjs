// Architecture gates for Session Bridge, a plain-JavaScript Manifest V3 extension.
//
// layer-boundaries     core/ stays free of browser APIs; layers only import downwards.
// storage-ownership    Each chrome.storage area has one owning module.
// sync-guard           Whatever copies a session must also run the cross-site safety check.
// no-network           Nothing in src/ can send data off the machine.
// no-unsafe-code       No eval, dynamic code, or HTML injection.
// manifest-permissions Declared permissions match what the code uses, and nothing else.

import fs from "node:fs";
import path from "node:path";
import { parse, walk, lineOf, ts, Report, isInside, findFiles } from "../lib/core.mjs";

const posix = path.posix;

/** Every module specifier a file imports: static imports, re-exports and import(). */
function importsOf(sf) {
  const found = [];
  walk(sf, (node) => {
    const isDeclaration =
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier;
    if (isDeclaration && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push({ specifier: node.moduleSpecifier.text, node });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      found.push({ specifier: node.arguments[0].text, node });
    }
  });
  return found;
}

/** Repo-relative path of a relative import, or null for a package or URL. */
function resolveImport(file, specifier) {
  if (!specifier.startsWith(".")) return null;
  return posix.normalize(posix.join(posix.dirname(file), specifier));
}

/** `chrome.<name>` references, including the namespace name and its node. */
function chromeNamespaces(sf) {
  const found = [];
  walk(sf, (node) => {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "chrome"
    ) {
      found.push({ name: node.name.text, node });
    }
  });
  return found;
}

/** Names of functions called anywhere in the file: foo(), obj.foo(). */
function calledNames(sf) {
  const names = new Set();
  walk(sf, (node) => {
    if (!ts.isCallExpression(node)) return;
    const callee = node.expression;
    if (ts.isIdentifier(callee)) names.add(callee.text);
    else if (ts.isPropertyAccessExpression(callee)) names.add(callee.name.text);
  });
  return names;
}

export function layerBoundaries({ root, files, options }) {
  const report = new Report("layer-boundaries");
  for (const file of files) {
    const layer = options.layers.find((candidate) => isInside(file, candidate.dir));
    if (!layer) continue;
    const sf = parse(root, file);

    for (const { specifier, node } of importsOf(sf)) {
      const target = resolveImport(file, specifier);
      const forbidden = (layer.forbidImportsFrom ?? []).find(
        (dir) => target && isInside(target, dir),
      );
      if (forbidden) {
        report.add(
          file,
          lineOf(sf, node),
          `${layer.dir} must not import from ${forbidden}`,
          `Layers only import downwards: ${layer.reason}`,
        );
      }
    }

    const banned = new Set(layer.forbidGlobals ?? []);
    walk(sf, (node) => {
      if (ts.isIdentifier(node) && banned.has(node.text) && !isPropertyName(node)) {
        report.add(
          file,
          lineOf(sf, node),
          `${layer.dir} must not use \`${node.text}\``,
          `Keep browser APIs in platform/ or the entry points. ${layer.reason}`,
        );
      }
    });
  }
  return report.violations;
}

/** True for the `b` in `a.b` and for object keys, which are names rather than references. */
function isPropertyName(identifier) {
  const parent = identifier.parent;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === identifier) ||
    (ts.isPropertyAssignment(parent) && parent.name === identifier)
  );
}

export function storageOwnership({ root, files, options }) {
  const report = new Report("storage-ownership");
  const owners = options.owners;
  for (const file of files) {
    const sf = parse(root, file);
    walk(sf, (node) => {
      const isStorageArea =
        ts.isPropertyAccessExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "chrome" &&
        node.expression.name.text === "storage";
      if (!isStorageArea) return;

      const area = node.name.text;
      if (!(area in owners)) {
        if (area !== "onChanged") {
          report.add(
            file,
            lineOf(sf, node),
            `chrome.storage.${area} is not an approved storage area`,
          );
        }
        return;
      }
      if (file !== owners[area]) {
        report.add(
          file,
          lineOf(sf, node),
          `chrome.storage.${area} may only be used in ${owners[area]}`,
          "Use that module's functions instead. Where data lives is part of the privacy promise.",
        );
      }
    });
  }
  return report.violations;
}

export function syncGuard({ root, files, options }) {
  const report = new Report("sync-guard");
  const { syncFunctions, definedIn, allowedCallers, guard } = options;
  for (const file of files) {
    if (file === definedIn) continue;
    const sf = parse(root, file);
    const calls = calledNames(sf);
    const syncCalls = syncFunctions.filter((name) => calls.has(name));
    if (syncCalls.length === 0) continue;

    if (!allowedCallers.includes(file)) {
      report.add(
        file,
        1,
        `${syncCalls.join(", ")} may only be called from ${allowedCallers.join(" and ")}`,
        "A new place that copies sessions needs human approval: add it to allowedCallers in the config.",
      );
      continue;
    }
    const importsGuard = importsOf(sf).some(
      ({ specifier }) => resolveImport(file, specifier) === guard.from,
    );
    if (!calls.has(guard.name) || !importsGuard) {
      report.add(
        file,
        1,
        `Copies sessions without calling ${guard.name} imported from ${guard.from}`,
        "Check whether the destination is related to the source before copying cookies to it.",
      );
    }
  }
  return report.violations;
}

export function noNetwork({ root, files, options }) {
  const report = new Report("no-network");
  const calls = new Set(options.bannedCalls);
  const constructors = new Set(options.bannedConstructors);
  const methods = new Set(options.bannedMethods);
  const hint = "Session data must never leave the browser.";

  for (const file of files) {
    const sf = parse(root, file);
    walk(sf, (node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        calls.has(node.expression.text)
      ) {
        report.add(
          file,
          lineOf(sf, node),
          `Network call ${node.expression.text}() is not allowed`,
          hint,
        );
      }
      if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        constructors.has(node.expression.text)
      ) {
        report.add(file, lineOf(sf, node), `new ${node.expression.text}() is not allowed`, hint);
      }
      if (ts.isPropertyAccessExpression(node) && methods.has(node.name.text)) {
        report.add(file, lineOf(sf, node), `.${node.name.text} is not allowed`, hint);
      }
    });
    for (const { specifier, node } of importsOf(sf)) {
      if (/^(https?:)?\/\//.test(specifier)) {
        report.add(
          file,
          lineOf(sf, node),
          `Importing code from ${specifier} is not allowed`,
          "All code ships inside the extension.",
        );
      }
    }
  }
  return report.violations;
}

export function noUnsafeCode({ root, files, options }) {
  const report = new Report("no-unsafe-code");
  const htmlProps = new Set(options.htmlInjection);
  const stringTimers = new Set(["setTimeout", "setInterval"]);

  for (const file of files) {
    const sf = parse(root, file);
    walk(sf, (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const name = node.expression.text;
        if (name === "eval") report.add(file, lineOf(sf, node), "eval() is not allowed");
        if (stringTimers.has(name) && ts.isStringLiteralLike(node.arguments[0])) {
          report.add(file, lineOf(sf, node), `${name}() with a string runs it as code`);
        }
      }
      if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "Function"
      ) {
        report.add(file, lineOf(sf, node), "new Function() is not allowed");
      }
      if (ts.isPropertyAccessExpression(node) && htmlProps.has(node.name.text)) {
        report.add(
          file,
          lineOf(sf, node),
          `.${node.name.text} injects HTML`,
          "Build elements and set textContent instead.",
        );
      }
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "document" &&
        node.expression.name.text === "write"
      ) {
        report.add(file, lineOf(sf, node), "document.write() is not allowed");
      }
    });
  }
  return report.violations;
}

const sameList = (a = [], b = []) =>
  JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

export function manifestPermissions({ root, options }) {
  const report = new Report("manifest-permissions");
  const manifestFile = options.manifest;
  const text = fs.readFileSync(path.join(root, manifestFile), "utf8");
  const manifest = JSON.parse(text);
  const lineFor = (key) =>
    Math.max(1, text.split("\n").findIndex((line) => line.includes(`"${key}"`)) + 1);

  const sourceFiles = findFiles(root, options.sourceFiles);
  const used = new Set(
    sourceFiles.flatMap((file) => chromeNamespaces(parse(root, file)).map((ref) => ref.name)),
  );

  const declared = manifest.permissions ?? [];
  for (const permission of declared) {
    if (!(permission in options.permissions)) {
      report.add(
        manifestFile,
        lineFor("permissions"),
        `Permission "${permission}" is not approved`,
        "Add it to the config with a reason, after a human review.",
      );
    }
  }
  for (const [permission, namespace] of Object.entries(options.namespaces)) {
    const has = declared.includes(permission);
    if (has && !used.has(namespace)) {
      report.add(
        manifestFile,
        lineFor("permissions"),
        `Permission "${permission}" is declared but chrome.${namespace} is never used`,
        "Remove permissions the code does not need.",
      );
    }
    if (!has && used.has(namespace)) {
      report.add(
        manifestFile,
        lineFor("permissions"),
        `chrome.${namespace} is used but "${permission}" is not declared`,
      );
    }
  }
  for (const key of ["host_permissions", "optional_host_permissions"]) {
    if (!sameList(manifest[key], options[key])) {
      report.add(
        manifestFile,
        lineFor(key),
        `${key} differ from the approved list`,
        `Approved: ${JSON.stringify(options[key])}`,
      );
    }
  }
  for (const key of options.forbiddenKeys) {
    if (key in manifest)
      report.add(manifestFile, lineFor(key), `Manifest key "${key}" is not allowed`);
  }
  return report.violations;
}
