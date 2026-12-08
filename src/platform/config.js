import { normalizeProject } from "../core/projects.js";

const DEFAULT_SETTINGS = Object.freeze({
  projects: [],
  activeProjectId: "",
  autoSync: false,
});

function normalizeProjects(value) {
  if (!Array.isArray(value)) return [];
  const ids = new Set();
  return value.flatMap((project) => {
    const normalized = normalizeProject(project, project?.id);
    if (!normalized || ids.has(normalized.id)) return [];
    ids.add(normalized.id);
    return [normalized];
  });
}

function resolveActiveProjectId(projects, requestedId) {
  return projects.some((project) => project.id === requestedId)
    ? requestedId
    : (projects[0]?.id ?? "");
}

function normalizeSettings(raw) {
  const projects = normalizeProjects(raw?.projects);
  return {
    projects,
    activeProjectId: resolveActiveProjectId(projects, raw?.activeProjectId),
    autoSync: Boolean(raw?.autoSync),
  };
}

export async function getSettings() {
  return normalizeSettings(await chrome.storage.sync.get(DEFAULT_SETTINGS));
}

export async function saveSettings(settings) {
  const normalized = normalizeSettings(settings);
  await chrome.storage.sync.set(normalized);
  return normalized;
}
