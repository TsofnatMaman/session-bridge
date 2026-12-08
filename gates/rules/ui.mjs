// UI gates for the popup, which is plain HTML, CSS and DOM code.
//
// css-tokens        Colors are defined once, in the tokens block. Everything else uses var(--…).
// no-inline-styles  No style attributes, <style> tags or style manipulation from script.
// dom-construction  Script creates only approved elements; the layout lives in the HTML.
// popup-ids         The ids the script looks up and the ids in the HTML are the same set.
// css-classes       Every class used in the HTML is styled, and every styled class is used.

import fs from "node:fs";
import path from "node:path";
import { parse, walk, lineOf, ts, Report } from "../lib/core.mjs";

const NAMED_COLORS = [
  "white",
  "black",
  "red",
  "green",
  "blue",
  "yellow",
  "orange",
  "purple",
  "pink",
  "gray",
  "grey",
  "silver",
  "maroon",
  "navy",
  "teal",
  "olive",
  "lime",
  "aqua",
  "fuchsia",
  "cyan",
  "magenta",
  "gold",
  "indigo",
  "violet",
  "crimson",
  "tomato",
  "salmon",
  "coral",
];
const COLOR_LITERAL = new RegExp(
  [
    "#[0-9a-fA-F]{3,8}\\b",
    "\\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\\(",
    `(?<![\\w-])(?:${NAMED_COLORS.join("|")})(?![\\w-])`,
  ].join("|"),
  "gi",
);

const read = (root, file) => fs.readFileSync(path.join(root, file), "utf8");
const lineAt = (text, index) => text.slice(0, index).split("\n").length;
const extensionOf = (file) => path.extname(file);

/** Blanks out comments but keeps every newline, so line numbers stay right. */
const withoutComments = (css) =>
  css.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "));

/** Every `selector { declarations }` pair, with the offset where the declarations start. */
function* cssRules(css) {
  for (const match of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    yield {
      selector: match[1].trim(),
      body: match[2],
      bodyStart: match.index + match[1].length + 1,
    };
  }
}

export function cssTokens({ root, files, options }) {
  const report = new Report("css-tokens");
  const tokenSelectors = new Set(options.tokenSelectors);
  for (const file of files.filter((candidate) => extensionOf(candidate) === ".css")) {
    const css = withoutComments(read(root, file));
    for (const { selector, body, bodyStart } of cssRules(css)) {
      if (tokenSelectors.has(selector)) continue;
      for (const match of body.matchAll(COLOR_LITERAL)) {
        report.add(
          file,
          lineAt(css, bodyStart + match.index),
          `Color literal "${match[0].replace(/\($/, "(…)")}" outside the tokens block`,
          `Define it in ${[...tokenSelectors].join(", ")} and use var(--…).`,
        );
      }
    }
  }
  return report.violations;
}

export function noInlineStyles({ root, files }) {
  const report = new Report("no-inline-styles");
  const hint = "Style with classes in the stylesheet.";
  for (const file of files) {
    if (extensionOf(file) === ".html") {
      const html = read(root, file);
      for (const match of html.matchAll(/\sstyle\s*=|<style[\s>]/gi)) {
        report.add(file, lineAt(html, match.index), "Inline styles are not allowed in HTML", hint);
      }
    } else if (extensionOf(file) === ".js") {
      const sf = parse(root, file);
      walk(sf, (node) => {
        const isStyleAccess =
          ts.isPropertyAccessExpression(node) &&
          ["style", "cssText", "adoptedStyleSheets"].includes(node.name.text);
        const isStyleAttribute =
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "setAttribute" &&
          ts.isStringLiteralLike(node.arguments[0]) &&
          node.arguments[0].text.toLowerCase() === "style";
        if (isStyleAccess || isStyleAttribute) {
          report.add(file, lineOf(sf, node), "Script must not set styles directly", hint);
        }
      });
    }
  }
  return report.violations;
}

export function domConstruction({ root, files, options }) {
  const report = new Report("dom-construction");
  const allowed = new Set(options.allowedElements);
  for (const file of files) {
    const sf = parse(root, file);
    walk(sf, (node) => {
      const isCreate =
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ["createElement", "createElementNS"].includes(node.expression.name.text);
      if (!isCreate) return;

      const tag = node.arguments[0];
      if (!ts.isStringLiteralLike(tag) || !allowed.has(tag.text)) {
        report.add(
          file,
          lineOf(sf, node),
          `Creating ${ts.isStringLiteralLike(tag) ? `<${tag.text}>` : "an element from a variable"} in script is not approved`,
          `Put the markup in the HTML and show or hide it. Approved: ${[...allowed].join(", ")}.`,
        );
      }
    });
  }
  return report.violations;
}

export function popupIds({ root, options }) {
  const report = new Report("popup-ids");
  const html = read(root, options.html);
  const htmlIds = new Map();
  for (const match of html.matchAll(/\sid="([^"]+)"/g)) {
    const line = lineAt(html, match.index);
    if (htmlIds.has(match[1])) report.add(options.html, line, `Duplicate id "${match[1]}"`);
    htmlIds.set(match[1], line);
  }

  const sf = parse(root, options.script);
  let list = null;
  walk(sf, (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === options.listName &&
      node.initializer &&
      ts.isArrayLiteralExpression(node.initializer)
    ) {
      list = node.initializer;
    }
  });
  if (!list) {
    report.add(options.script, 1, `No array named ${options.listName} found`);
    return report.violations;
  }

  // Ids the HTML points at itself (aria-labelledby, label for, …) are used without the script.
  const referenced = new Set(
    [...html.matchAll(/\s(?:aria-(?:labelledby|describedby|controls)|for)="([^"]+)"/g)].flatMap(
      (match) => match[1].split(/\s+/),
    ),
  );
  const scriptIds = new Set();
  for (const element of list.elements) {
    if (!ts.isStringLiteralLike(element)) continue;
    scriptIds.add(element.text);
    if (!htmlIds.has(element.text)) {
      report.add(
        options.script,
        lineOf(sf, element),
        `"${element.text}" is looked up but ${options.html} has no such id`,
      );
    }
  }
  for (const [id, line] of htmlIds) {
    if (!scriptIds.has(id) && !referenced.has(id) && !options.htmlOnly.includes(id)) {
      report.add(
        options.html,
        line,
        `id "${id}" is never used by ${options.script}`,
        "Remove it, or list it in the script.",
      );
    }
  }
  return report.violations;
}

function selectorClasses(css) {
  const found = new Map();
  for (const { selector, bodyStart } of cssRules(css)) {
    if (selector.startsWith("@")) continue;
    for (const match of selector.matchAll(/\.([A-Za-z_-][\w-]*)/g)) {
      if (!found.has(match[1])) found.set(match[1], lineAt(css, bodyStart));
    }
  }
  return found;
}

export function cssClasses({ root, options }) {
  const report = new Report("css-classes");
  const html = read(root, options.html);
  const css = withoutComments(read(root, options.css));

  const used = new Map();
  for (const match of html.matchAll(/\sclass="([^"]*)"/g)) {
    for (const name of match[1].split(/\s+/).filter(Boolean)) {
      if (!used.has(name)) used.set(name, lineAt(html, match.index));
    }
  }
  const styled = selectorClasses(css);
  const dynamic = new Set(options.dynamicClasses);

  for (const [name, line] of used) {
    if (!styled.has(name))
      report.add(options.html, line, `Class "${name}" is used but never styled`);
  }
  for (const [name, line] of styled) {
    if (!used.has(name) && !dynamic.has(name)) {
      report.add(options.css, line, `Class "${name}" is styled but never used`, "Delete the rule.");
    }
  }
  return report.violations;
}
