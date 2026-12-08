import { getSettings, saveSettings } from "./core/config.js";
import {
  defaultTargetPattern,
  findOverlappingProjects,
  normalizeProject,
  normalizeTargetPattern,
  projectMatchesDeployment,
} from "./core/projects.js";
import {
  canSync,
  needsCrossSiteWarning,
  normalizeHost,
  originPatternFromUrl,
} from "./core/urls.js";
import {
  DEFAULT_SYNC_OPTIONS,
  hasSelectedSyncOption,
  normalizeSyncOptions,
  replacedStorageLabels,
  selectedSyncLabels,
} from "./core/sync-options.js";
import { describeAccessNote, describeSyncResult } from "./core/sync-summary.js";
import { plural } from "./core/text.js";
import {
  findTabForHost,
  readTabState,
  syncStoredState,
  syncTabState,
} from "./platform/cookie-store.js";
import {
  getActivePersona,
  getPersonaState,
  removePersona,
  removeProjectPersonas,
  savePersonaSnapshot,
  setActivePersona,
} from "./platform/persona-vault.js";

const elementIds = [
  "projectSelect",
  "projectName",
  "sourceHost",
  "targetPattern",
  "useCurrent",
  "openSource",
  "quickStart",
  "projectPicker",
  "syncBody",
  "accessNote",
  "riskAck",
  "riskAckBox",
  "riskAckText",
  "setupPanel",
  "setupHint",
  "copyPanel",
  "personaPanel",
  "copyHint",
  "personaHint",
  "saveProject",
  "addProject",
  "deleteProject",
  "copyCookies",
  "copyLocalStorage",
  "copySessionStorage",
  "copyState",
  "personaSelect",
  "personaName",
  "capturePersona",
  "deletePersona",
  "personaState",
  "autoSync",
  "sync",
  "syncPlan",
  "sourceState",
  "targetState",
  "notice",
];
const elements = Object.fromEntries(elementIds.map((id) => [id, document.getElementById(id)]));

// ---------------------------------------------------------------------------
// State that lives as long as the popup is open
// ---------------------------------------------------------------------------

/** The tab the popup was opened on, which is the sync destination. */
let currentTab = null;
let editingProjectId = "";
/** True after "Add project": no saved project is selected until the new one is saved. */
let creatingNew = false;
/** The source→destination pair whose cross-site risk the user has confirmed. */
let acknowledgedPair = "";
/** The last pattern filled in automatically, so typing over it is never overwritten. */
let suggestedTargetPattern = "";
/**
 * Origins the next sync or persona capture needs. They are computed on refresh, because
 * Chrome only shows its permission prompt inside the click that asks for it.
 */
let syncOrigins = [];
let sourceOrigins = [];

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function setNotice(message, tone = "neutral") {
  elements.notice.textContent = message;
  elements.notice.dataset.tone = tone;
}

function errorMessage(error) {
  return String(error?.message ?? error);
}

/** Wraps an event handler so a failed storage or browser call is shown, never swallowed. */
function guarded(handler) {
  return async (...args) => {
    try {
      await handler(...args);
    } catch (error) {
      setNotice(`Something went wrong: ${errorMessage(error)}`, "error");
    }
  };
}

function currentHost() {
  return normalizeHost(currentTab?.url ?? "");
}

function projectForId(settings) {
  return settings.projects.find((project) => project.id === editingProjectId) ?? null;
}

async function loadProject() {
  const settings = await getSettings();
  return { settings, project: projectForId(settings) };
}

function formatCapturedAt(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

function formatCopyTypes(options) {
  const labels = selectedSyncLabels(options);
  return labels.length ? labels.join(", ") : "Nothing selected";
}

/** Chrome resolves immediately when access was already granted. */
async function requestSiteAccess(origins, deniedMessage) {
  if (origins.length === 0) return true;
  const granted = await chrome.permissions.request({ origins });
  if (!granted) setNotice(deniedMessage, "error");
  return granted;
}

/** Identifies a source→destination pair that needs the user's explicit confirmation, or "". */
function crossSitePair(project, targetHost) {
  if (!project || !canSync(project.sourceHost, targetHost)) return "";
  const risky = needsCrossSiteWarning(project.sourceHost, targetHost, {
    targetMatchesProject: projectMatchesDeployment(project, targetHost),
  });
  return risky ? `${project.sourceHost}→${targetHost}` : "";
}

async function hostsNeedingAccess(origins) {
  const hosts = [];
  for (const origin of origins) {
    if (!(await chrome.permissions.contains({ origins: [origin] }))) {
      hosts.push(normalizeHost(origin));
    }
  }
  return hosts;
}

// ---------------------------------------------------------------------------
// Rendering: refresh() gathers one view, and each render function paints one area
// ---------------------------------------------------------------------------

async function refresh({ keepForm = false } = {}) {
  const settings = await getSettings();
  [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  chooseEditedProject(settings, keepForm);

  const view = await loadView(settings);
  renderProjects(view, keepForm);
  renderCopyOptions(view);
  renderPersonas(view);
  renderSource(view);
  renderDestination(view);
  renderSyncAction(view);
  const { message, tone } = statusNotice(view);
  setNotice(message, tone);
}

function chooseEditedProject(settings, keepForm) {
  if (!settings.projects.some((project) => project.id === editingProjectId)) {
    editingProjectId = "";
  }
  const mayPickSavedProject = !keepForm && !creatingNew;
  if (!editingProjectId && settings.projects.length > 0 && mayPickSavedProject) {
    editingProjectId = settings.activeProjectId;
  }
}

async function loadView(settings) {
  const project = projectForId(settings);
  const targetHost = currentHost();
  const sourceTab = project ? await findTabForHost(project.sourceHost) : null;
  const personaState = project
    ? await getPersonaState(project.id)
    : { activePersonaId: "", personas: [] };
  const activePersona = personaState.personas.find(
    (persona) => persona.id === personaState.activePersonaId,
  );
  const syncOptions = project?.syncOptions ?? DEFAULT_SYNC_OPTIONS;

  const currentOrigin = originPatternFromUrl(currentTab?.url ?? "");
  const sourceOrigin = originPatternFromUrl(sourceTab?.url ?? "");
  syncOrigins = [currentOrigin, activePersona ? "" : sourceOrigin].filter(Boolean);
  sourceOrigins = [sourceOrigin].filter(Boolean);

  const riskPair = crossSitePair(project, targetHost);
  return {
    settings,
    project,
    targetHost,
    sourceTab,
    personaState,
    activePersona,
    syncOptions,
    hasSelectedTypes: hasSelectedSyncOption(syncOptions),
    newAccessHosts: await hostsNeedingAccess(syncOrigins),
    riskPair,
    riskUnacknowledged: Boolean(riskPair) && acknowledgedPair !== riskPair,
  };
}

function renderProjects({ settings, project, targetHost, sourceTab, activePersona }, keepForm) {
  replaceProjectOptions(settings.projects);
  if (!keepForm) fillProjectForm(project);
  elements.autoSync.checked = settings.autoSync;

  elements.projectPicker.hidden = settings.projects.length === 0;
  elements.syncBody.hidden = !project;
  elements.copyPanel.hidden = !project;
  elements.personaPanel.hidden = !project;
  elements.setupHint.textContent = project ? project.label : "New project";
  elements.copyHint.textContent = project?.label ?? "";
  elements.personaHint.textContent = project?.label ?? "";
  if (!project) elements.setupPanel.open = true;

  elements.quickStart.hidden = Boolean(project) || !targetHost;
  elements.quickStart.textContent = `Use ${targetHost} as the source`;
  elements.useCurrent.disabled = !targetHost;
  elements.deleteProject.disabled = !project;
  elements.openSource.hidden = !project || Boolean(sourceTab) || Boolean(activePersona);
}

function renderCopyOptions({ project, syncOptions, hasSelectedTypes }) {
  const normalized = normalizeSyncOptions(syncOptions);
  elements.copyCookies.checked = normalized.cookies;
  elements.copyLocalStorage.checked = normalized.localStorage;
  elements.copySessionStorage.checked = normalized.sessionStorage;
  for (const control of copyControls) control.disabled = !project;

  if (!project) {
    elements.copyState.textContent =
      "Save a project first. All data types will be selected by default.";
  } else if (hasSelectedTypes) {
    elements.copyState.textContent = `Saved automatically for this project: ${formatCopyTypes(syncOptions)}.`;
  } else {
    elements.copyState.textContent = "Choose at least one data type before syncing.";
  }
}

function renderPersonas({ project, sourceTab, personaState, activePersona }) {
  const liveOption = document.createElement("option");
  liveOption.value = "";
  liveOption.textContent = "Live source session";
  const personaOptions = personaState.personas.map((persona) => {
    const option = document.createElement("option");
    option.value = persona.id;
    option.textContent = persona.label;
    return option;
  });
  elements.personaSelect.replaceChildren(liveOption, ...personaOptions);
  elements.personaSelect.value = personaState.activePersonaId;
  elements.personaName.value = activePersona?.label ?? "";

  elements.capturePersona.textContent = activePersona
    ? "Update selected from source"
    : "Save new persona";
  elements.personaSelect.disabled = !project;
  elements.personaName.disabled = !project;
  elements.capturePersona.disabled = !project || !sourceTab;
  elements.deletePersona.disabled = !activePersona;
  elements.personaState.textContent = describePersonas({ project, personaState, activePersona });
}

function describePersonas({ project, personaState, activePersona }) {
  if (!project) return "Save a project before adding personas.";
  if (activePersona) {
    const saved = `${plural(activePersona.cookieCount, "cookie")} and ${plural(activePersona.storageItemCount, "storage item")} saved locally`;
    const when = activePersona.capturedAt
      ? ` on ${formatCapturedAt(activePersona.capturedAt)}`
      : "";
    return `“${activePersona.label}” is the selected source · ${saved}${when}. ${describeExpiry(activePersona.earliestExpiry)}`;
  }
  if (personaState.personas.length > 0) {
    return `${plural(personaState.personas.length, "saved persona")}. Live source session is active.`;
  }
  return "Save the current source session as a named persona. Snapshots stay only in this Chrome profile.";
}

function describeExpiry(iso) {
  if (!iso) return "Update it if sign-in stops working.";
  return new Date(iso).getTime() <= Date.now()
    ? "Some saved cookies have expired — update this persona from a signed-in source tab."
    : `Earliest cookie expiry: ${formatCapturedAt(iso)}.`;
}

function renderSource({ project, sourceTab, activePersona }) {
  if (!project) {
    elements.sourceState.textContent = "Save a project to create a reusable source";
  } else if (activePersona) {
    elements.sourceState.textContent = `Saved persona ready · ${activePersona.label}`;
  } else if (sourceTab) {
    elements.sourceState.textContent = `Source tab ready · ${project.sourceHost}`;
  } else {
    elements.sourceState.textContent = `Open ${project.sourceHost} to sync this project`;
  }
}

function renderDestination({ project, targetHost, newAccessHosts, riskPair }) {
  elements.riskAck.hidden = !riskPair;
  elements.riskAckBox.checked = Boolean(riskPair) && acknowledgedPair === riskPair;
  if (riskPair) {
    elements.riskAckText.textContent = `I understand the risk and trust ${targetHost} with my ${project.sourceHost} session.`;
  }

  const isOtherHost = project && targetHost && targetHost !== project.sourceHost;
  const accessNote = isOtherHost
    ? describeAccessNote({
        newAccessHosts,
        sourceHost: project.sourceHost,
        targetHost,
        crossSite: Boolean(riskPair),
      })
    : "";
  elements.accessNote.textContent = accessNote;
  elements.accessNote.hidden = !accessNote;

  elements.targetState.textContent = targetHost
    ? `Destination · ${targetHost} (Chrome asks for access to new sites when you sync)`
    : "Open the site you want to sync into (a regular http/https page)";
}

function renderSyncAction(view) {
  const { project, targetHost, sourceTab, activePersona, syncOptions, hasSelectedTypes } = view;
  const hasSource = Boolean(sourceTab || activePersona);
  elements.sync.disabled =
    !project ||
    !hasSource ||
    !hasSelectedTypes ||
    !canSync(project.sourceHost, targetHost) ||
    view.riskUnacknowledged;
  elements.sync.textContent = hasSelectedTypes
    ? `Sync ${plural(selectedSyncLabels(syncOptions).length, "data type")} to this site`
    : "Choose data to sync";
  elements.syncPlan.textContent = describeSyncPlan(view);
}

function describeSyncPlan({ project, targetHost, activePersona, syncOptions }) {
  if (!project)
    return "Save a project to see the source, destination, and data that will be synced.";
  if (!targetHost) return "Open the site you want to sync into to use it as the destination.";

  const source = activePersona
    ? `saved persona “${activePersona.label}”`
    : `live session at ${project.sourceHost}`;
  const replaced = replacedStorageLabels(syncOptions);
  const replacement = replaced.length
    ? ` · Replaces existing ${replaced.join(" and ")} in the destination`
    : "";
  return `From: ${source} → To: ${targetHost} · Copy: ${formatCopyTypes(syncOptions)}${replacement}`;
}

/** The single most useful thing to tell the user right now. */
function statusNotice(view) {
  const { settings, project, targetHost, sourceTab, activePersona } = view;
  if (!project) {
    return {
      message: creatingNew
        ? "Name the project and save its source site. The target pattern is optional."
        : "Add a project once, then switch between saved sources whenever you need.",
      tone: "neutral",
    };
  }
  if (!targetHost) {
    return { message: "The destination must be a regular http/https page.", tone: "neutral" };
  }
  if (targetHost === project.sourceHost) {
    return {
      message: "The selected source and destination must be different hosts.",
      tone: "neutral",
    };
  }
  if (!view.hasSelectedTypes) {
    return { message: "Choose at least one data type in What to copy.", tone: "neutral" };
  }
  if (!sourceTab && !activePersona) {
    return {
      message: "Keep the selected project's source tab open, then return here.",
      tone: "neutral",
    };
  }
  if (view.riskUnacknowledged) {
    return {
      message:
        "This destination is not covered by the project's target pattern. Tick the box above to confirm you trust it, then sync.",
      tone: "error",
    };
  }
  if (settings.autoSync && !project.targetPattern) {
    return {
      message: "Manual sync is ready. Add a target pattern before enabling automatic routing.",
      tone: "neutral",
    };
  }
  return {
    message: `Ready to sync “${project.label}”. Browser-data values are never shown in this UI.`,
    tone: "ready",
  };
}

function replaceProjectOptions(projects) {
  const options = projects.map((project) => {
    const option = document.createElement("option");
    option.value = project.id;
    option.textContent = project.label;
    return option;
  });
  const addOption = document.createElement("option");
  addOption.value = "";
  addOption.textContent = "+ Add project";
  elements.projectSelect.replaceChildren(...options, addOption);
  elements.projectSelect.value = editingProjectId;
}

function fillProjectForm(project) {
  elements.projectName.value = project?.label ?? "";
  elements.sourceHost.value = project?.sourceHost ?? "";
  elements.targetPattern.value = project?.targetPattern ?? "";
  suggestedTargetPattern = "";
  updateTargetPatternSuggestion();
}

function updateTargetPatternSuggestion() {
  const suggestion = defaultTargetPattern(elements.sourceHost.value);
  const currentValue = elements.targetPattern.value.trim();
  elements.targetPattern.placeholder = suggestion || "my-app-*.vercel.app";

  if (suggestion && (!currentValue || currentValue === suggestedTargetPattern)) {
    elements.targetPattern.value = suggestion;
  }
  suggestedTargetPattern = suggestion;
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

elements.projectSelect.addEventListener(
  "change",
  guarded(async () => {
    if (!elements.projectSelect.value) {
      elements.addProject.click();
      return;
    }
    creatingNew = false;
    editingProjectId = elements.projectSelect.value;
    const settings = await getSettings();
    await saveSettings({ ...settings, activeProjectId: editingProjectId });
    await refresh();
  }),
);

elements.addProject.addEventListener(
  "click",
  guarded(async () => {
    creatingNew = true;
    editingProjectId = "";
    await refresh();
    elements.projectName.focus();
  }),
);

elements.useCurrent.addEventListener(
  "click",
  guarded(async () => {
    const host = currentHost();
    if (!host) {
      setNotice("Open the site you want to use as a source (a regular http/https page).", "error");
      return;
    }
    elements.sourceHost.value = host;
    updateTargetPatternSuggestion();
    if (!elements.projectName.value.trim()) elements.projectName.value = host;
    setNotice("Source filled from the current tab. Save the project to use it.", "ready");
  }),
);

elements.openSource.addEventListener(
  "click",
  guarded(async () => {
    const { project } = await loadProject();
    if (!project) return;
    await chrome.tabs.create({ url: `https://${project.sourceHost}/` });
    window.close();
  }),
);

elements.sourceHost.addEventListener("input", updateTargetPatternSuggestion);

/**
 * Validates and stores a project (a new one when none is being edited).
 * Returns false after showing the reason when the fields are invalid.
 */
async function saveProjectFields(fields) {
  const { settings, project: existing } = await loadProject();
  const project = normalizeProject(fields, existing?.id);
  if (!project) {
    setNotice(
      "Enter the source site hostname, such as my-project.vercel.app or app.example.com.",
      "error",
    );
    return false;
  }
  if (fields.targetPattern.trim() && !normalizeTargetPattern(fields.targetPattern)) {
    setNotice(
      "Use a host pattern with at most one *, such as marketing-*.vercel.app or *.staging.example.com.",
      "error",
    );
    return false;
  }

  const projects = existing
    ? settings.projects.map((candidate) => (candidate.id === project.id ? project : candidate))
    : [...settings.projects, project];
  creatingNew = false;
  editingProjectId = project.id;
  await saveSettings({ ...settings, projects, activeProjectId: project.id });
  elements.setupPanel.open = false;
  await refresh();

  const overlaps = findOverlappingProjects(projects, project);
  if (overlaps.length > 0) {
    const names = overlaps.map((other) => `“${other.label}”`).join(", ");
    setNotice(
      `Saved, but this target pattern overlaps ${names}. Automatic sync skips sites that match more than one project.`,
      "error",
    );
  } else {
    setNotice(`Saved “${project.label}”.`, "success");
  }
  return true;
}

const saveFormProject = guarded(() =>
  saveProjectFields({
    label: elements.projectName.value,
    sourceHost: elements.sourceHost.value,
    targetPattern: elements.targetPattern.value,
    syncOptions: syncOptionsFromControls(),
  }),
);

elements.saveProject.addEventListener("click", saveFormProject);
for (const input of [elements.projectName, elements.sourceHost, elements.targetPattern]) {
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") void saveFormProject();
  });
}

// First-run shortcut: one click turns the current site into the first project.
elements.quickStart.addEventListener(
  "click",
  guarded(async () => {
    const host = currentHost();
    if (!host) return;
    editingProjectId = "";
    await saveProjectFields({
      label: host,
      sourceHost: host,
      targetPattern: defaultTargetPattern(host),
      syncOptions: DEFAULT_SYNC_OPTIONS,
    });
  }),
);

elements.deleteProject.addEventListener(
  "click",
  guarded(async () => {
    const { settings, project } = await loadProject();
    if (!project) return;

    const { personas } = await getPersonaState(project.id);
    const personaNote = personas.length
      ? ` Its ${plural(personas.length, "saved persona")} will be permanently removed too.`
      : "";
    if (!window.confirm(`Delete project “${project.label}”?${personaNote}`)) return;

    const projects = settings.projects.filter((candidate) => candidate.id !== project.id);
    await removeProjectPersonas(project.id);
    creatingNew = false;
    editingProjectId = projects[0]?.id ?? "";
    await saveSettings({ ...settings, projects, activeProjectId: editingProjectId });
    await refresh();
    setNotice(`Deleted “${project.label}”.`, "ready");
  }),
);

elements.autoSync.addEventListener(
  "change",
  guarded(async () => {
    const settings = await getSettings();
    await saveSettings({ ...settings, autoSync: elements.autoSync.checked });
    await refresh({ keepForm: true });
  }),
);

// ---------------------------------------------------------------------------
// What to copy
// ---------------------------------------------------------------------------

const copyControls = [elements.copyCookies, elements.copyLocalStorage, elements.copySessionStorage];

function syncOptionsFromControls() {
  return {
    cookies: elements.copyCookies.checked,
    localStorage: elements.copyLocalStorage.checked,
    sessionStorage: elements.copySessionStorage.checked,
  };
}

async function saveSyncOptionsFromControls() {
  const { settings, project } = await loadProject();
  if (!project) return;

  const syncOptions = syncOptionsFromControls();
  const projects = settings.projects.map((candidate) =>
    candidate.id === project.id ? { ...candidate, syncOptions } : candidate,
  );
  await saveSettings({ ...settings, projects });
  await refresh({ keepForm: true });
}

for (const control of copyControls) {
  control.addEventListener("change", guarded(saveSyncOptionsFromControls));
}

// ---------------------------------------------------------------------------
// Personas
// ---------------------------------------------------------------------------

elements.personaSelect.addEventListener(
  "change",
  guarded(async () => {
    const { project } = await loadProject();
    if (!project) return;

    await setActivePersona(project.id, elements.personaSelect.value);
    await refresh({ keepForm: true });
  }),
);

async function savePersonaFromSource() {
  const granted = await requestSiteAccess(
    sourceOrigins,
    "Chrome access to the source site was not granted, so the persona was not saved.",
  );
  if (!granted) return;
  const { project } = await loadProject();
  if (!project) return;

  const sourceTab = await findTabForHost(project.sourceHost);
  if (!sourceTab) {
    setNotice(`Open ${project.sourceHost} before saving a persona.`, "error");
    await refresh();
    return;
  }

  const label = elements.personaName.value.trim();
  if (!label) {
    setNotice("Give this persona a name, such as Admin or Member.", "error");
    return;
  }

  elements.capturePersona.disabled = true;
  setNotice(`Saving “${label}” locally…`);
  try {
    const persona = await savePersonaSnapshot({
      projectId: project.id,
      personaId: elements.personaSelect.value,
      label,
      state: await readTabState(sourceTab.id),
    });
    await refresh({ keepForm: true });
    setNotice(
      `Saved “${persona.label}” with ${plural(persona.cookieCount, "cookie")} and ${plural(persona.storageItemCount, "storage item")} in this Chrome profile.`,
      "success",
    );
  } catch (error) {
    setNotice(`Persona could not be saved: ${errorMessage(error)}`, "error");
    elements.capturePersona.disabled = false;
  }
}

elements.capturePersona.addEventListener("click", guarded(savePersonaFromSource));

elements.deletePersona.addEventListener(
  "click",
  guarded(async () => {
    const { project } = await loadProject();
    const personaId = elements.personaSelect.value;
    if (!project || !personaId) return;

    const label = elements.personaSelect.selectedOptions[0]?.textContent ?? "this persona";
    if (
      !window.confirm(`Delete saved persona “${label}”? Its saved session cannot be recovered.`)
    ) {
      return;
    }
    await removePersona(project.id, personaId);
    await refresh({ keepForm: true });
    setNotice("Saved persona removed from this Chrome profile.", "ready");
  }),
);

// ---------------------------------------------------------------------------
// Syncing
// ---------------------------------------------------------------------------

elements.riskAckBox.addEventListener(
  "change",
  guarded(async () => {
    const { project } = await loadProject();
    acknowledgedPair = elements.riskAckBox.checked ? crossSitePair(project, currentHost()) : "";
    await refresh({ keepForm: true });
  }),
);

function describeSyncFailure(error) {
  const detail = errorMessage(error);
  const debuggerHint = /debugger|attach|DevTools/i.test(detail)
    ? " Close DevTools for both tabs, then try again."
    : "";
  return `Sync could not finish: ${detail}.${debuggerHint}`;
}

async function syncToCurrentTab() {
  const granted = await requestSiteAccess(
    syncOrigins,
    "Chrome access to the source or destination site was not granted, so nothing was copied.",
  );
  if (!granted) return;

  const { project } = await loadProject();
  const targetHost = currentHost();
  if (
    !project ||
    !hasSelectedSyncOption(project.syncOptions) ||
    !canSync(project.sourceHost, targetHost)
  ) {
    return;
  }

  const persona = await getActivePersona(project.id);
  const sourceTab = persona ? null : await findTabForHost(project.sourceHost);
  if (!persona && !sourceTab) {
    setNotice(`Open ${project.sourceHost} and try again.`, "error");
    await refresh();
    return;
  }

  const riskPair = crossSitePair(project, targetHost);
  if (riskPair && acknowledgedPair !== riskPair) {
    setNotice("Confirm the cross-site warning before syncing.", "error");
    return;
  }

  elements.sync.disabled = true;
  setNotice(
    persona
      ? `Copying saved persona “${persona.label}”…`
      : `Copying “${project.label}” browser state securely…`,
  );
  try {
    const result = persona
      ? await syncStoredState(persona.state, currentTab.id, project.syncOptions)
      : await syncTabState(sourceTab.id, currentTab.id, project.syncOptions);
    const outcome = describeSyncResult(result, project.syncOptions, {
      fromPersona: Boolean(persona),
    });
    if (outcome.blocked) {
      setNotice(outcome.message, "error");
      elements.sync.disabled = false;
      return;
    }

    setNotice(outcome.message, outcome.needsReview ? "error" : "success");
    await chrome.tabs.reload(currentTab.id);
    // Stay open when something failed, so the user can read what was skipped.
    if (outcome.needsReview) elements.sync.disabled = false;
    else window.close();
  } catch (error) {
    setNotice(describeSyncFailure(error), "error");
    elements.sync.disabled = false;
  }
}

elements.sync.addEventListener("click", guarded(syncToCurrentTab));

refresh().catch((error) => setNotice(`Could not load settings: ${errorMessage(error)}`, "error"));
