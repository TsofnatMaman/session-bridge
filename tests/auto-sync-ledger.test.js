import assert from "node:assert/strict";
import test from "node:test";

const sessionData = {};
const keysOf = (keys) => (typeof keys === "string" ? [keys] : Object.keys(keys ?? {}));
globalThis.chrome = {
  storage: {
    session: {
      async get(keys) {
        // Yield like the real asynchronous API so concurrent callers interleave.
        await Promise.resolve();
        return Object.fromEntries(
          keysOf(keys)
            .filter((key) => key in sessionData)
            .map((key) => [key, sessionData[key]]),
        );
      },
      async set(values) {
        await Promise.resolve();
        Object.assign(sessionData, values);
      },
      async remove(keys) {
        await Promise.resolve();
        for (const key of keysOf(keys)) delete sessionData[key];
      },
    },
  },
};

const { forgetAutoSynced, markAutoSynced, wasAutoSynced, wasSessionApplied } =
  await import("../src/platform/auto-sync-ledger.js");

test("a tab is auto-synced once per deployment host", async () => {
  assert.equal(await wasAutoSynced(7, "app-git-x.vercel.app"), false);

  await markAutoSynced(7, "app-git-x.vercel.app");
  assert.equal(await wasAutoSynced(7, "app-git-x.vercel.app"), true);
  assert.equal(await wasAutoSynced(7, "app-git-y.vercel.app"), false);
  assert.equal(await wasAutoSynced(8, "app-git-x.vercel.app"), false);

  assert.equal(await wasSessionApplied(7, "app-git-x.vercel.app"), false);
  await markAutoSynced(7, "app-git-x.vercel.app", true);
  assert.equal(await wasSessionApplied(7, "app-git-x.vercel.app"), true);
  assert.equal(await wasSessionApplied(7, "app-git-y.vercel.app"), false);

  await forgetAutoSynced(7);
  assert.equal(await wasAutoSynced(7, "app-git-x.vercel.app"), false);
});

test("tabs that finish loading at the same moment do not erase each other", async () => {
  const tabIds = Array.from({ length: 25 }, (_, index) => 100 + index);

  await Promise.all(tabIds.map((tabId) => markAutoSynced(tabId, `app-${tabId}.vercel.app`)));
  for (const tabId of tabIds) {
    assert.equal(await wasAutoSynced(tabId, `app-${tabId}.vercel.app`), true, `tab ${tabId}`);
  }

  await Promise.all(tabIds.map((tabId) => forgetAutoSynced(tabId)));
  for (const tabId of tabIds) {
    assert.equal(await wasAutoSynced(tabId, `app-${tabId}.vercel.app`), false, `tab ${tabId}`);
  }
});
