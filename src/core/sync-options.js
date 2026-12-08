/** Every kind of browser data the extension can copy. The order is the order shown to the user. */
export const SYNC_TYPES = Object.freeze([
  { key: "cookies", label: "Cookies" },
  { key: "localStorage", label: "Local Storage" },
  { key: "sessionStorage", label: "Session Storage" },
]);

/** The Web Storage areas: they replace (not merge into) the destination's data. Keys match `window`. */
export const STORAGE_TYPES = SYNC_TYPES.filter(({ key }) => key !== "cookies");

export const DEFAULT_SYNC_OPTIONS = Object.freeze(
  Object.fromEntries(SYNC_TYPES.map(({ key }) => [key, true])),
);

export function normalizeSyncOptions(value) {
  if (!value || typeof value !== "object") return { ...DEFAULT_SYNC_OPTIONS };
  return Object.fromEntries(SYNC_TYPES.map(({ key }) => [key, Boolean(value[key])]));
}

function selectedLabels(types, options) {
  const normalized = normalizeSyncOptions(options);
  return types.filter(({ key }) => normalized[key]).map(({ label }) => label);
}

export function hasSelectedSyncOption(options) {
  return selectedLabels(SYNC_TYPES, options).length > 0;
}

export function selectedSyncLabels(options) {
  return selectedLabels(SYNC_TYPES, options);
}

export function replacedStorageLabels(options) {
  return selectedLabels(STORAGE_TYPES, options);
}
