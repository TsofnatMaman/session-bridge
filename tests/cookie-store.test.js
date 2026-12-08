import assert from "node:assert/strict";
import test from "node:test";

const SOURCE = { id: 1, url: "https://my-app.vercel.app/" };
const PREVIEW = { id: 2, url: "https://my-app-abc-team.vercel.app/dashboard" };
const LOCAL = { id: 3, url: "http://localhost:3000/" };
const tabs = new Map([SOURCE, PREVIEW, LOCAL].map((tab) => [tab.id, tab]));

function fakeStorage(initial = []) {
  const map = new Map(initial);
  return {
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    clear: () => map.clear(),
    entries: () => [...map.entries()],
  };
}
const emptyPage = () => ({ localStorage: fakeStorage(), sessionStorage: fakeStorage() });
const pages = new Map();

const calls = { set: [], getAll: [], debugger: [], detach: 0 };
const behavior = {
  getAll: () => [],
  set: (details) => ({ name: details.name }),
  sendCommand: () => ({ cookies: [] }),
};

globalThis.chrome = {
  tabs: { get: async (tabId) => tabs.get(tabId) },
  cookies: {
    getAllCookieStores: async () => [{ id: "0", tabIds: [...tabs.keys()] }],
    getAll: async (query) => {
      calls.getAll.push(query);
      return behavior.getAll(query);
    },
    set: async (details) => {
      calls.set.push(details);
      return behavior.set(details);
    },
  },
  debugger: {
    attach: async () => {},
    sendCommand: async (_target, method, params) => {
      calls.debugger.push({ method, params });
      return behavior.sendCommand(method, params);
    },
    detach: async () => {
      calls.detach += 1;
    },
  },
  scripting: {
    executeScript: async ({ target, func, args = [] }) => {
      const pageStorage = pages.get(target.tabId) ?? emptyPage();
      globalThis.window = pageStorage;
      return [{ result: func(...args) }];
    },
  },
};

const { readTabState, syncStoredState } = await import("../src/platform/cookie-store.js");

const COOKIES_ONLY = { cookies: true, localStorage: false, sessionStorage: false };

function cookie(overrides = {}) {
  return {
    name: "session",
    value: "abc123",
    domain: "my-app.vercel.app",
    path: "/",
    secure: true,
    httpOnly: true,
    sameSite: "lax",
    session: false,
    expirationDate: 2_000_000_000,
    hostOnly: true,
    ...overrides,
  };
}

function reset() {
  calls.set.length = 0;
  calls.getAll.length = 0;
  calls.debugger.length = 0;
  calls.detach = 0;
  behavior.getAll = () => [];
  behavior.set = (details) => ({ name: details.name });
  behavior.sendCommand = () => ({ cookies: [] });
}

async function writeCookies(cookies, targetTabId = PREVIEW.id) {
  return syncStoredState({ cookies, cookieTransport: "cookies" }, targetTabId, COOKIES_ONLY);
}

test("host-only cookies stay host-only when written to the destination", async () => {
  reset();
  await writeCookies([cookie()]);

  const [written] = calls.set;
  assert.equal("domain" in written, false);
  assert.equal(written.url, "https://my-app-abc-team.vercel.app/");
  assert.equal(written.httpOnly, true);
  assert.equal(written.secure, true);
  assert.equal(written.sameSite, "lax");
});

test("domain cookies are re-scoped to the destination host", async () => {
  reset();
  await writeCookies([cookie({ domain: ".my-app.vercel.app", hostOnly: false })]);

  assert.equal(calls.set[0].domain, "my-app-abc-team.vercel.app");
});

test("__Host- cookies never receive a Domain attribute", async () => {
  reset();
  await writeCookies([
    cookie({ name: "__Host-session", hostOnly: false, domain: ".my-app.vercel.app" }),
  ]);

  assert.equal("domain" in calls.set[0], false);
});

test("localhost destinations never receive a Domain attribute", async () => {
  reset();
  await writeCookies([cookie({ domain: ".my-app.vercel.app", hostOnly: false })], LOCAL.id);

  assert.equal("domain" in calls.set[0], false);
  assert.equal(calls.set[0].url, "http://localhost:3000/");
});

test("session cookies get no expiry and persistent cookies keep theirs", async () => {
  reset();
  await writeCookies([
    cookie({ name: "temp", session: true, expirationDate: undefined }),
    cookie({ name: "keep" }),
  ]);

  const byName = Object.fromEntries(calls.set.map((details) => [details.name, details]));
  assert.equal("expirationDate" in byName.temp, false);
  assert.equal(byName.keep.expirationDate, 2_000_000_000);
});

test("partition keys are re-pointed at the destination site", async () => {
  reset();
  await writeCookies([
    cookie({
      name: "widget",
      partitionKey: { topLevelSite: "https://my-app.vercel.app", hasCrossSiteAncestor: false },
    }),
    cookie({
      name: "plain-partition",
      partitionKey: { topLevelSite: "https://my-app.vercel.app" },
    }),
  ]);

  const byName = Object.fromEntries(calls.set.map((details) => [details.name, details]));
  assert.deepEqual(byName.widget.partitionKey, {
    topLevelSite: "https://my-app-abc-team.vercel.app",
    hasCrossSiteAncestor: false,
  });
  assert.deepEqual(byName["plain-partition"].partitionKey, {
    topLevelSite: "https://my-app-abc-team.vercel.app",
  });
});

test("cookies the browser refuses are counted, not hidden", async () => {
  reset();
  behavior.set = (details) => (details.name === "rejected" ? null : { name: details.name });

  const result = await writeCookies([cookie({ name: "accepted" }), cookie({ name: "rejected" })]);

  assert.equal(result.cookies.copied, 1);
  assert.equal(result.cookies.failed, 1);
  assert.equal(result.failed, 1);
});

test("reads unpartitioned cookies and every partition through the Cookies API", async () => {
  reset();
  const shared = cookie({ name: "shared" });
  behavior.getAll = (query) =>
    query.partitionKey
      ? [
          shared,
          cookie({ name: "widget", partitionKey: { topLevelSite: "https://my-app.vercel.app" } }),
        ]
      : [shared, cookie({ name: "other-site", domain: "unrelated.example.com" })];

  const state = await readTabState(SOURCE.id, COOKIES_ONLY);

  assert.equal(state.cookieTransport, "cookies");
  assert.deepEqual(state.cookies.map((entry) => entry.name).sort(), ["shared", "widget"]);
  assert.equal(calls.getAll.length, 2);
  assert.deepEqual(calls.getAll[1].partitionKey, {});
  assert.equal(calls.debugger.length, 0);
});

test("falls back to DevTools Protocol only when the Cookies API returns nothing", async () => {
  reset();
  behavior.sendCommand = (method) =>
    method === "Network.getAllCookies"
      ? {
          cookies: [
            {
              name: "session",
              value: "abc123",
              domain: "my-app.vercel.app",
              path: "/",
              secure: true,
              httpOnly: true,
              sameSite: "Lax",
              session: true,
              expires: -1,
            },
            {
              name: "elsewhere",
              value: "x",
              domain: "unrelated.example.com",
              path: "/",
              expires: -1,
            },
          ],
        }
      : {};

  const state = await readTabState(SOURCE.id, COOKIES_ONLY);

  assert.equal(state.cookieTransport, "devtools-protocol");
  assert.deepEqual(
    state.cookies.map((entry) => [entry.name, entry.sameSite, entry.hostOnly]),
    [["session", "lax", true]],
  );
  assert.equal(calls.debugger[0].method, "Network.getAllCookies");
  assert.equal(calls.detach, 1);
});

test("the debugger is always detached, even when a command fails", async () => {
  reset();
  behavior.sendCommand = () => {
    throw new Error("Another debugger is already attached");
  };

  await assert.rejects(readTabState(SOURCE.id, COOKIES_ONLY), /already attached/);
  assert.equal(calls.detach, 1);
});

test("stored DevTools-Protocol cookies are written back through the same channel", async () => {
  reset();
  behavior.sendCommand = () => ({ success: true });

  const result = await syncStoredState(
    {
      cookies: [
        cookie({ domain: ".my-app.vercel.app", hostOnly: false, sameSite: "no_restriction" }),
      ],
      cookieTransport: "devtools-protocol",
    },
    PREVIEW.id,
    COOKIES_ONLY,
  );

  assert.equal(calls.debugger[0].method, "Network.setCookie");
  assert.equal(calls.debugger[0].params.domain, "my-app-abc-team.vercel.app");
  assert.equal(calls.debugger[0].params.sameSite, "None");
  assert.equal(calls.set.length, 0);
  assert.equal(result.cookies.copied, 1);
  assert.equal(calls.detach, 1);
});

test("storage is read from and replaced in only the selected areas", async () => {
  pages.set(1, {
    localStorage: fakeStorage([["theme", "dark"]]),
    sessionStorage: fakeStorage([["step", "2"]]),
  });
  pages.set(2, {
    localStorage: fakeStorage([["stale", "x"]]),
    sessionStorage: fakeStorage([["keep", "me"]]),
  });
  const localOnly = { cookies: false, localStorage: true, sessionStorage: false };

  const state = await readTabState(1, localOnly);
  assert.deepEqual(state.localStorage, [["theme", "dark"]]);
  assert.deepEqual(state.sessionStorage, []);

  const result = await syncStoredState(state, 2, localOnly);
  assert.deepEqual(result.localStorage, { copied: 1 });
  assert.deepEqual(result.sessionStorage, { copied: 0 });
  assert.deepEqual(result.appliedTypes, ["Local Storage"]);
  assert.deepEqual(pages.get(2).localStorage.entries(), [["theme", "dark"]]);
  assert.deepEqual(pages.get(2).sessionStorage.entries(), [["keep", "me"]]);
});
