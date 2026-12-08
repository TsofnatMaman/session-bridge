const KEY_PREFIX = "auto-synced-tab:";

/**
 * Remembers which deployment host each tab was already auto-synced to.
 * Kept in chrome.storage.session so it survives MV3 service-worker restarts
 * but never outlives the browser session.
 *
 * Each tab has its own storage key. A single shared object would be read, changed and
 * rewritten as a whole, so two tabs finishing loading at the same time could erase
 * each other's entry and be synced a second time.
 */
function keyFor(tabId) {
  return `${KEY_PREFIX}${tabId}`;
}

async function readEntry(tabId) {
  const key = keyFor(tabId);
  const stored = await chrome.storage.session.get(key);
  const entry = stored[key];
  return entry && typeof entry === "object" && typeof entry.host === "string" ? entry : null;
}

export async function wasAutoSynced(tabId, host) {
  return (await readEntry(tabId))?.host === host;
}

/** True only when the automatic sync actually wrote data into this tab's deployment. */
export async function wasSessionApplied(tabId, host) {
  const entry = await readEntry(tabId);
  return entry?.host === host && entry.applied === true;
}

/** Records an attempt (applied=false) before syncing and the outcome (applied=true) after. */
export async function markAutoSynced(tabId, host, applied = false) {
  await chrome.storage.session.set({ [keyFor(tabId)]: { host, applied } });
}

export async function forgetAutoSynced(tabId) {
  await chrome.storage.session.remove(keyFor(tabId));
}
