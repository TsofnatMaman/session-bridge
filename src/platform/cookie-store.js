import { normalizeSyncOptions, STORAGE_TYPES } from "../core/sync-options.js";
import { cookieSiteFromUrl, normalizeHost, supportsCookieDomain } from "../core/urls.js";

function hostMatchesCookieDomain(host, domain) {
  const cookieDomain = domain.replace(/^\./, "").toLowerCase();
  const normalizedHost = host.toLowerCase();
  return normalizedHost === cookieDomain || normalizedHost.endsWith(`.${cookieDomain}`);
}

function cookieIdentity(cookie) {
  const partition = cookie.partitionKey;
  return [
    cookie.name,
    cookie.domain,
    cookie.path,
    partition?.topLevelSite ?? "",
    partition?.hasCrossSiteAncestor === true ? "cross-site" : "",
  ].join("\u0000");
}

function dedupe(cookies) {
  const seen = new Set();
  return cookies.filter((cookie) => {
    const identity = cookieIdentity(cookie);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

function cookieUrl(origin, path) {
  return new URL(path?.startsWith("/") ? path : "/", origin).href;
}

async function getTabContext(tabId) {
  const [tab, stores] = await Promise.all([
    chrome.tabs.get(tabId),
    chrome.cookies.getAllCookieStores(),
  ]);
  if (!tab.url) throw new Error("The selected tab has no URL.");

  const url = new URL(tab.url);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Choose a regular HTTP(S) page.");
  }

  const store = stores.find((candidate) => candidate.tabIds.includes(tabId));
  if (!store) throw new Error("Chrome did not expose a cookie store for this tab.");
  return { tab, url, storeId: store.id };
}

/**
 * Finds an open tab on a host. Tabs are filtered by hostname here because the
 * `url` query filter only matches hosts the extension already has access to.
 */
export async function findTabForHost(host) {
  const tabs = await chrome.tabs.query({});
  return tabs.find((tab) => normalizeHost(tab.url ?? "") === host) ?? null;
}

async function withDebugger(tabId, operation) {
  const target = { tabId };
  await chrome.debugger.attach(target, "1.3");
  try {
    return await operation((method, params) => chrome.debugger.sendCommand(target, method, params));
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}

/** DevTools Protocol sameSite values mapped to the ones the cookies API uses. */
const SAME_SITE_FROM_PROTOCOL = { Strict: "strict", Lax: "lax", None: "no_restriction" };
const SAME_SITE_TO_PROTOCOL = Object.fromEntries(
  Object.entries(SAME_SITE_FROM_PROTOCOL).map(([protocol, api]) => [api, protocol]),
);

function protocolCookieToCookie(cookie) {
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: SAME_SITE_FROM_PROTOCOL[cookie.sameSite] ?? "unspecified",
    session: cookie.session,
    expirationDate: cookie.expires >= 0 ? cookie.expires : undefined,
    hostOnly: !cookie.domain.startsWith("."),
    partitionKey: cookie.partitionKey,
    priority: cookie.priority,
  };
}

async function readWithDevToolsProtocol(tabId, url) {
  const { cookies = [] } = await withDebugger(tabId, (send) => send("Network.getAllCookies"));
  return cookies
    .map(protocolCookieToCookie)
    .filter((cookie) => hostMatchesCookieDomain(url.hostname, cookie.domain));
}

/**
 * Reads every browser cookie scoped to a tab's host. Chrome's normal cookies API
 * is preferred; CDP is a narrow fallback for browser builds where partitioned
 * cookies are omitted from that API despite appearing in DevTools.
 */
async function readTabCookies(tabId) {
  const context = await getTabContext(tabId);
  const [unpartitioned, everyPartition] = await Promise.all([
    chrome.cookies.getAll({ storeId: context.storeId }),
    chrome.cookies.getAll({ storeId: context.storeId, partitionKey: {} }),
  ]);
  const cookies = dedupe([...unpartitioned, ...everyPartition]).filter((cookie) =>
    hostMatchesCookieDomain(context.url.hostname, cookie.domain),
  );

  if (cookies.length > 0) return { ...context, cookies, transport: "cookies" };

  return {
    ...context,
    cookies: await readWithDevToolsProtocol(tabId, context.url),
    transport: "devtools-protocol",
  };
}

const storageKeys = STORAGE_TYPES.map(({ key }) => key);

/** Reads the tab's Local Storage and Session Storage through Chrome's scripting API. */
async function readTabStorage(tabId, keys) {
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    args: [keys],
    func: (areas) => {
      const read = (storage) => {
        const entries = [];
        for (let index = 0; index < storage.length; index += 1) {
          const key = storage.key(index);
          if (key !== null) entries.push([key, storage.getItem(key)]);
        }
        return entries;
      };
      return Object.fromEntries(areas.map((area) => [area, read(window[area])]));
    },
  });
  const snapshot = injection?.result;
  return Object.fromEntries(
    keys.map((key) => [key, Array.isArray(snapshot?.[key]) ? snapshot[key] : []]),
  );
}

/** Captures the complete browser state currently supported by this extension. */
export async function readTabState(tabId, syncOptions) {
  const options = normalizeSyncOptions(syncOptions);
  const selectedStorage = storageKeys.filter((key) => options[key]);
  const cookies = options.cookies
    ? await readTabCookies(tabId)
    : { cookies: [], transport: "cookies" };
  const storage = selectedStorage.length > 0 ? await readTabStorage(tabId, selectedStorage) : {};
  return {
    cookies: cookies.cookies,
    cookieTransport: cookies.transport,
    ...Object.fromEntries(storageKeys.map((key) => [key, storage[key] ?? []])),
  };
}

/** A partitioned cookie follows the user to the destination, so its partition becomes that site. */
function retargetPartitionKey(partitionKey, targetUrl) {
  return {
    topLevelSite: cookieSiteFromUrl(targetUrl),
    ...(partitionKey.hasCrossSiteAncestor !== undefined
      ? { hasCrossSiteAncestor: partitionKey.hasCrossSiteAncestor }
      : {}),
  };
}

function shouldSetCookieDomain(cookie, targetUrl) {
  return (
    !cookie.hostOnly &&
    !cookie.name.startsWith("__Host-") &&
    supportsCookieDomain(targetUrl.hostname)
  );
}

/** The fields both ways of writing a cookie share, aimed at the destination site. */
function targetCookieFields(cookie, targetUrl) {
  const fields = {
    name: cookie.name,
    value: cookie.value,
    url: cookieUrl(targetUrl.origin, cookie.path),
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
  };
  if (shouldSetCookieDomain(cookie, targetUrl)) fields.domain = targetUrl.hostname;
  if (cookie.partitionKey) {
    fields.partitionKey = retargetPartitionKey(cookie.partitionKey, targetUrl);
  }
  return fields;
}

/** The expiry of a persistent cookie, in seconds since the epoch; undefined for session cookies. */
function persistentExpiry(cookie) {
  return !cookie.session && Number.isFinite(cookie.expirationDate)
    ? cookie.expirationDate
    : undefined;
}

function targetCookieDetails(cookie, target) {
  const details = {
    ...targetCookieFields(cookie, target.url),
    sameSite: cookie.sameSite,
    storeId: target.storeId,
  };
  const expiry = persistentExpiry(cookie);
  if (expiry !== undefined) details.expirationDate = expiry;
  return details;
}

function targetProtocolCookie(cookie, targetUrl) {
  const details = targetCookieFields(cookie, targetUrl);
  const sameSite = SAME_SITE_TO_PROTOCOL[cookie.sameSite];
  if (sameSite) details.sameSite = sameSite;
  if (cookie.priority) details.priority = cookie.priority;
  const expiry = persistentExpiry(cookie);
  if (expiry !== undefined) details.expires = expiry;
  return details;
}

async function copyWithCookiesApi(cookies, target) {
  const outcomes = await Promise.allSettled(
    cookies.map((cookie) => chrome.cookies.set(targetCookieDetails(cookie, target))),
  );
  const copied = outcomes.filter(
    (outcome) => outcome.status === "fulfilled" && outcome.value,
  ).length;
  return { copied, failed: outcomes.length - copied, transport: "cookies" };
}

async function copyWithDevToolsProtocol(cookies, target) {
  return withDebugger(target.tab.id, async (send) => {
    let copied = 0;
    let failed = 0;
    for (const cookie of cookies) {
      try {
        const result = await send("Network.setCookie", targetProtocolCookie(cookie, target.url));
        if (result?.success === false) failed += 1;
        else copied += 1;
      } catch {
        failed += 1;
      }
    }
    return { copied, failed, transport: "devtools-protocol" };
  });
}

async function copyStoredCookies(cookies, transport, targetTabId) {
  if (!Array.isArray(cookies) || cookies.length === 0) {
    return { copied: 0, failed: 0, sourceCount: 0 };
  }
  const target = await getTabContext(targetTabId);
  const result =
    transport === "devtools-protocol"
      ? await copyWithDevToolsProtocol(cookies, target)
      : await copyWithCookiesApi(cookies, target);
  return { ...result, sourceCount: cookies.length };
}

/** Replaces the chosen storage areas of a tab. Returns how many items each now holds. */
async function writeTabStorage(tabId, state, keys) {
  const snapshot = Object.fromEntries(
    keys.map((key) => [key, Array.isArray(state?.[key]) ? state[key] : []]),
  );
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    args: [snapshot],
    func: (areas) => {
      const copied = {};
      for (const [area, entries] of Object.entries(areas)) {
        window[area].clear();
        for (const [key, value] of entries) window[area].setItem(key, value);
        copied[area] = entries.length;
      }
      return copied;
    },
  });
  return Object.fromEntries(keys.map((key) => [key, injection?.result?.[key] ?? 0]));
}

/**
 * Applies a captured live session or saved persona to a destination tab.
 * Selected storage areas replace the destination area so stale persona keys do
 * not remain; cookies retain Chrome's usual set-by-name behavior.
 */
export async function syncStoredState(state, targetTabId, syncOptions) {
  const options = normalizeSyncOptions(syncOptions);
  const source = state && typeof state === "object" ? state : {};
  const result = {
    copied: 0,
    failed: 0,
    sourceCount: 0,
    appliedTypes: [],
    cookies: { copied: 0, failed: 0 },
    ...Object.fromEntries(storageKeys.map((key) => [key, { copied: 0 }])),
  };

  if (options.cookies) {
    const cookies = await copyStoredCookies(source.cookies, source.cookieTransport, targetTabId);
    result.cookies = { copied: cookies.copied, failed: cookies.failed };
    result.copied += cookies.copied;
    result.failed += cookies.failed;
    result.sourceCount += cookies.sourceCount;
    if (cookies.copied > 0) result.appliedTypes.push("Cookies");
  }

  const selectedStorage = storageKeys.filter((key) => options[key]);
  if (selectedStorage.length > 0) {
    const copied = await writeTabStorage(targetTabId, source, selectedStorage);
    for (const key of selectedStorage) {
      result[key] = { copied: copied[key] };
      result.copied += copied[key];
      result.sourceCount += Array.isArray(source[key]) ? source[key].length : 0;
      result.appliedTypes.push(STORAGE_TYPES.find((type) => type.key === key).label);
    }
  }

  if (result.sourceCount === 0 && result.appliedTypes.length === 0) {
    result.reason = "source-empty";
  }
  return result;
}

/** Reads selected state from a source tab and applies it to a destination tab. */
export async function syncTabState(sourceTabId, targetTabId, syncOptions) {
  const source = await readTabState(sourceTabId, syncOptions);
  return syncStoredState(source, targetTabId, syncOptions);
}
