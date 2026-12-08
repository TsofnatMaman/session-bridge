/**
 * A tiny fake browser for popup.js: just enough DOM and `chrome` API to load the popup,
 * click its buttons and read back what it rendered.
 */

class FakeElement {
  constructor(id = "") {
    this.id = id;
    this.textContent = "";
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.open = false;
    this.value = "";
    this.placeholder = "";
    this.dataset = {};
    this.children = [];
    this.listeners = {};
  }

  addEventListener(type, listener) {
    (this.listeners[type] ??= []).push(listener);
  }

  async dispatch(type, event = {}) {
    for (const listener of this.listeners[type] ?? []) await listener({ type, ...event });
  }

  click() {
    return this.dispatch("click");
  }

  focus() {}

  replaceChildren(...children) {
    this.children = children;
  }

  get selectedOptions() {
    return this.children.filter((child) => child.value === this.value);
  }
}

function settle() {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

/**
 * Creates a popup environment.
 *   projects: saved projects, personas: { [projectId]: persona[] } with an active persona id,
 *   tabs: open tabs, activeTab: the tab the popup was opened on,
 *   grantedOrigins: origins Chrome already allows.
 */
export function createPopupEnv({
  projects = [],
  activeProjectId = "",
  autoSync = false,
  personas = {},
  tabs = [],
  activeTab,
  grantedOrigins = "all",
} = {}) {
  const store = { sync: { projects, activeProjectId, autoSync }, local: {}, session: {} };
  if (Object.keys(personas).length > 0) {
    store.local["persona-vault-v1"] = { projects: personas };
  }
  const elements = new Map();
  const log = { reloaded: [], created: [], closed: 0, cookiesSet: [], requested: [] };
  const allTabs = [...tabs, ...(activeTab ? [activeTab] : [])];

  const area = (name) => ({
    async get(keys) {
      const data = store[name];
      if (typeof keys === "string") return keys in data ? { [keys]: data[keys] } : {};
      return Object.fromEntries(Object.entries(keys ?? {}).map(([k, v]) => [k, data[k] ?? v]));
    },
    async set(values) {
      Object.assign(store[name], values);
    },
    async remove(key) {
      delete store[name][key];
    },
  });

  globalThis.document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new FakeElement(id));
      return elements.get(id);
    },
    createElement: () => new FakeElement(),
  };
  globalThis.window = { confirm: () => true, close: () => (log.closed += 1) };
  const allowed = (origins) =>
    grantedOrigins === "all" || origins.every((origin) => grantedOrigins.includes(origin));
  globalThis.chrome = {
    storage: { sync: area("sync"), local: area("local"), session: area("session") },
    tabs: {
      query: async (query) => (query?.active ? [activeTab].filter(Boolean) : allTabs),
      get: async (id) => allTabs.find((tab) => tab.id === id),
      create: async (tab) => log.created.push(tab.url),
      reload: async (id) => log.reloaded.push(id),
    },
    permissions: {
      contains: async ({ origins }) => allowed(origins),
      request: async ({ origins }) => {
        log.requested.push(origins);
        return true;
      },
    },
    cookies: {
      getAllCookieStores: async () => [{ id: "0", tabIds: allTabs.map((tab) => tab.id) }],
      getAll: async () => [
        {
          name: "session",
          value: "abc",
          domain: "my-app.vercel.app",
          path: "/",
          secure: true,
          httpOnly: true,
          sameSite: "lax",
          session: true,
          hostOnly: true,
        },
      ],
      set: async (details) => {
        log.cookiesSet.push(details);
        return { name: details.name };
      },
    },
    scripting: {
      executeScript: async () => [{ result: { localStorage: [], sessionStorage: [] } }],
    },
  };

  let instance = 0;
  return {
    elements,
    log,
    store,
    el: (id) => globalThis.document.getElementById(id),
    /** Loads a fresh copy of the popup and waits for its first render. */
    async open() {
      instance += 1;
      await import(`../../src/popup.js?instance=${instance}-${Math.random()}`);
      await settle();
    },
    settle,
    /** Everything the popup rendered, for comparing two versions of popup.js. */
    snapshot() {
      return Object.fromEntries(
        [...elements.entries()].map(([id, element]) => [
          id,
          {
            text: element.textContent,
            hidden: element.hidden,
            disabled: element.disabled,
            checked: element.checked,
            open: element.open,
            value: element.value,
            placeholder: element.placeholder,
            tone: element.dataset.tone ?? "",
            options: element.children.map((child) => [child.value, child.textContent]),
          },
        ]),
      );
    },
  };
}

const PREVIEW = "https://my-app-abc-team.vercel.app/dashboard";

export const tabs = {
  source: { id: 1, url: "https://my-app.vercel.app/" },
  preview: { id: 2, url: PREVIEW },
  stranger: { id: 3, url: "https://evil.vercel.app/" },
  example: { id: 4, url: "https://app.example.com/" },
  internal: { id: 5, url: "chrome://extensions" },
};

export const project = {
  id: "p1",
  label: "My app",
  sourceHost: "my-app.vercel.app",
  targetPattern: "my-app-*-team.vercel.app",
  syncOptions: { cookies: true, localStorage: true, sessionStorage: true },
};

export const persona = {
  id: "u1",
  label: "Admin",
  capturedAt: "2026-12-01T10:00:00.000Z",
  state: {
    cookies: [
      {
        name: "session",
        value: "abc",
        domain: "my-app.vercel.app",
        path: "/",
        secure: true,
        httpOnly: true,
        sameSite: "lax",
        session: false,
        expirationDate: 4_000_000_000,
        hostOnly: true,
      },
    ],
    cookieTransport: "cookies",
    localStorage: [["theme", "dark"]],
    sessionStorage: [],
  },
};
