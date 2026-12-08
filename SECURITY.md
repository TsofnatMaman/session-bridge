# Security Policy

Session Bridge handles authentication cookies and browser storage, so security reports are taken
seriously.

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Use GitHub's private reporting instead:
**Security → Report a vulnerability** on this repository
(<https://github.com/TsofnatMaman/session-bridge/security/advisories/new>).

Include the affected version, steps to reproduce and the impact you observed. You can expect an
initial response within a few days.

## Supported versions

Only the latest release receives security fixes.

## Security model

- Cookie and storage values stay inside your Chrome profile. The extension makes no network
  requests and has no remote components.
- Project settings (names, hostnames, target patterns and options) are stored in
  `chrome.storage.sync`, so Chrome may sync them to your Google account. They contain no cookie or
  storage values. Personas are stored only in `chrome.storage.local`.
- Persona snapshots are stored unencrypted in `chrome.storage.local`. Anyone with access to your
  Chrome profile can read them.
- Copying a session gives the destination site the source's signed-in state. The extension requires
  an explicit acknowledgement for sites outside the project (another registrable domain, or another
  owner's subdomain on a shared platform such as `vercel.app`) and never auto-syncs across them.
  Auto-sync only targets hosts that match a project's pattern, so keep patterns specific: include
  your team slug (`my-app-*-myteam.vercel.app`) so another team's similarly named project cannot match.
- The `debugger` permission is used only as a short-lived fallback, when the Cookies API returns no
  cookies for the page, and the debugger is detached as soon as the operation finishes.
