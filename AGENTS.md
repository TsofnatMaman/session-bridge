# Rules for AI agents

This project is protected by deterministic gates. **Work is not done until `npm run check` passes.**
When a gate fails, fix the code, not the gate.

- **Layers**: `src/core/` is pure logic and never uses `chrome`, `document` or `window`. Browser
  APIs live in `src/platform/`, `src/popup.js` and `src/background.js`. Layers import downwards only.
- **Storage**: each `chrome.storage` area has one owner (`sync` in `platform/config.js`, `local` in
  `platform/persona-vault.js`, `session` in `platform/auto-sync-ledger.js`). Cookie or storage
  values never go to `sync`. Use the owner's functions.
- **Syncing sessions**: only `popup.js` and `background.js` may call `syncTabState` or
  `syncStoredState`, and each must check the destination with `needsCrossSiteWarning`.
- **No network, no dynamic code**: no `fetch`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`, `eval`,
  `new Function` or `innerHTML`. Build DOM nodes and set `textContent`.
- **UI**: colors exist only as tokens in the `:root` block of `src/popup.css`; use `var(--…)`.
  No `style` attributes, no `element.style`, no `<style>`. Put markup in `popup.html` and toggle
  `hidden` or data attributes. Every id and class must be both defined and used.
- **Permissions**: do not add a permission or host pattern. Stop and ask.
- **Reuse**: before adding a helper, search for one. The same name must not be exported twice.
- **Tests**: logic in `core/` needs unit tests. Never log, display or transmit cookie or storage values.

Need a new permission, exception or gate change? Stop and ask. Protected files (gates, the lock file,
the manifest, ESLint config, CI workflows, hooks, CODEOWNERS, this file) are hash-locked; only a
human can approve changes with `npm run gates:approve`.
