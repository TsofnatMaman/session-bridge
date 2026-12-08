# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Extension icon (toolbar, extensions page and Chrome Web Store sizes).
- `minimum_chrome_version` 119, the first version with partitioned-cookie support in the Cookies API.
- Tests for the cookie layer (host-only and `__Host-` cookies, partition keys, `localhost`
  destinations, failure counting and the DevTools-Protocol fallback) and for concurrent ledger writes.
- Deterministic gates (`npm run gates`) that enforce the architecture, the storage layout, the
  manifest permissions and the no-network promise, with a hash lock, CODEOWNERS and Claude Code
  hooks protecting the rules themselves. UI gates keep colors in tokens, forbid inline styles and
  keep the popup's ids and classes consistent.

### Changed

- Popup colors now come from design tokens in `popup.css`; an unused CSS rule was removed.
- `config.js` moved from `core/` to `platform/`, because it uses `chrome.storage`.
- Shared hosting platforms (`vercel.app`, `github.io`, `netlify.app`, `pages.dev` and others) are now
  treated as one site per subdomain. Copying a session to another owner's subdomain requires the
  confirmation checkbox unless the destination matches the project's target pattern.
- Target patterns on shared platforms must keep at least three fixed characters next to the wildcard,
  so patterns such as `*.vercel.app` are rejected.
- Internal cleanup for readability: the popup renders from one view model split into small render
  functions, duplicated cookie code is shared, data types are defined in one table, and
  unreachable fallbacks were removed.
- README and SECURITY now state that project settings use `chrome.storage.sync`, recommend including
  the team slug in Vercel patterns and document when the debugger fallback runs.

### Fixed

- Counts in the popup now read "1 cookie" and "1 storage item" instead of "1 cookies".
- Tabs that finished loading at the same moment could erase each other's auto-sync record, causing a
  second automatic sync that overwrote a sign-out. The record is now stored per tab.

## [2.0.0]

### Added

- Any http(s) site, including `localhost` and `127.0.0.1`, can be a source or destination. Sites
  outside `*.vercel.app` are optional host permissions requested on demand.
- Per-project choice of data types to copy (cookies, Local Storage, Session Storage).
- Saved test personas with capture time and cookie-expiry hints.
- Auto-sync for new tabs matching a single project's target pattern, with an overlap warning when
  saving conflicting patterns and a ✓ badge on tabs where a session was applied.
- Per-type sync summary that reports skipped cookies and keeps the popup open on partial failure.
- Inline acknowledgement required before copying a session between unrelated sites.
- "Open source site in a new tab" shortcut and one-click first-run project creation.

### Changed

- Redesigned the popup around a sync-first flow; the popup is now available on every tab.
- Auto-sync runs once per tab and deployment, tracked in `chrome.storage.session`.
- Confirmation before deleting a project or persona.

### Fixed

- Target patterns no longer match hosts shorter than their fixed prefix and suffix combined.
- Failures in popup handlers are shown to the user instead of being silently dropped.

### Removed

- Migration code for settings saved in earlier formats. Data stored in those formats is no longer
  read.
