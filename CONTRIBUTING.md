# Contributing

Thanks for your interest in Session Bridge! Bug reports, ideas and pull requests are welcome.

## Getting started

```bash
git clone https://github.com/TsofnatMaman/session-bridge.git
cd session-bridge
npm ci
npm run check
```

Load the [`src/`](src) folder in `chrome://extensions` (Developer mode → **Load unpacked**) to try
your changes. Reload the extension after editing files.

## Workflow

1. Open an issue first for anything beyond a small fix, so the approach can be agreed.
2. Create a branch from `main` and keep the change focused on one concern.
3. Run `npm run check` (lint, formatting, tests and gates) before pushing.
4. Open a pull request and fill in the template.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/)
(`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`).

## Guidelines

- Keep browser-independent logic in `src/core/` and Chrome API calls in `src/platform/`, popup or
  background code. Logic in `core/` must be covered by unit tests.
- The icon lives in one place, `src/icons/icon.svg`; the popup uses it directly. After editing it, run `npm run build:icons` and commit the regenerated PNGs.
- Never log, display or transmit cookie or storage values.
- Request the minimum permissions; new permissions need a justification in the pull request and an
  entry in the README permissions table.
- Update `CHANGELOG.md` under an "Unreleased" heading for user-visible changes.

## Gates

`npm run gates` runs deterministic checks that parse the source and fail on any violation. They
enforce rules that reviews tend to miss, especially in AI-assisted changes:

| Gate                   | Fails when                                                                              |
| ---------------------- | --------------------------------------------------------------------------------------- |
| `layer-boundaries`     | `core/` uses `chrome`, `document` or `window`, or a layer imports upwards               |
| `storage-ownership`    | A `chrome.storage` area is used outside the one module that owns it                     |
| `sync-guard`           | Code that copies sessions is not an approved caller, or skips `needsCrossSiteWarning`   |
| `no-network`           | `fetch`, `XMLHttpRequest`, `WebSocket`, `sendBeacon` or remote imports appear in `src/` |
| `no-unsafe-code`       | `eval`, `new Function`, string timers or HTML injection appear in `src/`                |
| `manifest-permissions` | A permission or host pattern is added, unused, or undeclared                            |
| `css-tokens`           | A color literal appears in CSS outside the `:root` tokens block                         |
| `no-inline-styles`     | HTML has a `style` attribute or `<style>`, or script sets styles directly               |
| `dom-construction`     | Script creates an element that is not approved; the layout belongs in the HTML          |
| `popup-ids`            | The ids `popup.js` looks up and the ids in `popup.html` differ                          |
| `css-classes`          | A class is used but not styled, or styled but not used                                  |
| `duplicate-exports`    | The same name is exported from two modules                                              |
| `protected-files`      | A gate, the manifest, the CI workflow or an agent file changed without approval         |

Gates check structure, not correctness. They do not replace review or tests, and a pattern they
don't recognize can slip through. When a gate fails, fix the code, not the gate.

Protected files are locked by hash in `gates/approved.lock.json`. After reviewing a change to one,
a maintainer runs `npm run gates:approve` in an interactive terminal. `.github/CODEOWNERS` makes
that review mandatory on GitHub. Exceptions go in `gates/gates.config.mjs` with a written reason.

## Manual verification

The popup, background worker and `platform/` adapters are not covered by automated tests. For
changes that touch them, verify in a loaded extension:

- Manual sync of cookies, Local Storage and Session Storage between two sites.
- The permission prompt on a site that has not been granted yet.
- Persona capture, switch and delete.
- Auto-sync runs once per tab, and the overlap warning appears for conflicting patterns.
- Cross-site acknowledgement keeps **Sync** disabled until ticked.

## Reporting security issues

Please follow [SECURITY.md](SECURITY.md) instead of opening a public issue.
