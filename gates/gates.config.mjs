// The only file to edit per project. Protected: changes need `npm run gates:approve`.
// Set any gate to `false` to turn it off.

export default {
  include: ["src/**/*.js"],
  exclude: [],

  gates: {
    "protected-files": {
      lockFile: "gates/approved.lock.json",
      files: [
        "gates/**/*.mjs",
        "gates/hooks/*",
        "src/manifest.json",
        "eslint.config.js",
        ".claude/settings.json",
        ".github/workflows/*.yml",
        ".github/CODEOWNERS",
        "AGENTS.md",
        "CLAUDE.md",
      ],
    },

    // core/ is pure logic that tests can run anywhere. Browser APIs live in platform/ and the entry points.
    "layer-boundaries": {
      layers: [
        {
          dir: "src/core",
          forbidImportsFrom: ["src/platform", "src/popup.js", "src/background.js"],
          forbidGlobals: ["chrome", "document", "window"],
          reason: "core/ is pure logic with no browser APIs.",
        },
        {
          dir: "src/platform",
          forbidImportsFrom: ["src/popup.js", "src/background.js"],
          reason: "platform/ is used by the entry points, never the other way around.",
        },
      ],
    },

    // Where each kind of data lives. Cookie values must never reach storage.sync, which Google syncs between devices.
    "storage-ownership": {
      owners: {
        sync: "src/platform/config.js",
        local: "src/platform/persona-vault.js",
        session: "src/platform/auto-sync-ledger.js",
      },
    },

    // The analog of "every API function checks permissions": whatever copies a session checks the destination first.
    "sync-guard": {
      syncFunctions: ["syncTabState", "syncStoredState"],
      definedIn: "src/platform/cookie-store.js",
      allowedCallers: ["src/popup.js", "src/background.js"],
      guard: { name: "needsCrossSiteWarning", from: "src/core/urls.js" },
    },

    // "Nothing leaves your browser", enforced.
    "no-network": {
      bannedCalls: ["fetch", "importScripts"],
      bannedConstructors: ["XMLHttpRequest", "WebSocket", "EventSource", "RTCPeerConnection"],
      bannedMethods: ["sendBeacon"],
    },

    "no-unsafe-code": {
      htmlInjection: ["innerHTML", "outerHTML", "insertAdjacentHTML"],
    },

    // Every permission has a reason, and the manifest cannot grow without a human approving it.
    "manifest-permissions": {
      files: ["src/manifest.json"],
      manifest: "src/manifest.json",
      sourceFiles: ["src/**/*.js"],
      permissions: {
        tabs: "Find the source tab and read destination URLs.",
        storage: "Save projects, personas and settings in this browser.",
        cookies: "Read and write the session cookies that are copied.",
        debugger: "Fallback for partitioned cookies the Cookies API omits.",
        scripting: "Read and write Local Storage and Session Storage in tabs.",
        unlimitedStorage: "Saved personas can be larger than the default quota.",
      },
      // A permission and the chrome.* namespace that proves the code needs it.
      namespaces: {
        tabs: "tabs",
        storage: "storage",
        cookies: "cookies",
        debugger: "debugger",
        scripting: "scripting",
      },
      host_permissions: ["https://*.vercel.app/*"],
      optional_host_permissions: ["https://*/*", "http://*/*"],
      forbiddenKeys: [
        "content_scripts",
        "externally_connectable",
        "web_accessible_resources",
        "content_security_policy",
      ],
    },

    // One place defines colors; the stylesheet and the script only reference them.
    "css-tokens": {
      files: ["src/**/*.css"],
      tokenSelectors: [":root"],
    },

    // The look lives in popup.css. Script toggles `hidden`, data attributes and text, never styles.
    "no-inline-styles": {
      files: ["src/**/*.{html,js}"],
    },

    // The popup's layout is in popup.html; script only creates the elements listed here.
    "dom-construction": {
      files: ["src/**/*.js"],
      allowedElements: ["option"],
    },

    "popup-ids": {
      files: ["src/popup.html"],
      html: "src/popup.html",
      script: "src/popup.js",
      listName: "elementIds",
      htmlOnly: [],
    },

    "css-classes": {
      files: ["src/popup.html"],
      html: "src/popup.html",
      css: "src/popup.css",
      dynamicClasses: [],
    },

    "duplicate-exports": {
      files: ["src/**/*.js"],
      ignoreNames: [],
    },
  },

  // Each exception needs a reason. Example:
  // { rule: "no-network", file: "src/some-file.js", reason: "Why this file may do it, in a full sentence." }
  exceptions: [],
};
