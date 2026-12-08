import assert from "node:assert/strict";
import test from "node:test";

import { createPopupEnv, persona, project, tabs } from "./support/popup-env.js";

const openProject = {
  projects: [project],
  activeProjectId: project.id,
  tabs: [tabs.source],
  activeTab: tabs.preview,
};

test("first run offers to turn the current site into the first project", async () => {
  const env = createPopupEnv({ activeTab: tabs.example });
  await env.open();

  assert.equal(env.el("quickStart").hidden, false);
  assert.equal(env.el("quickStart").textContent, "Use app.example.com as the source");
  assert.equal(env.el("syncBody").hidden, true);
  assert.equal(env.el("sync").disabled, true);

  await env.el("quickStart").click();
  const [saved] = env.store.sync.projects;
  assert.equal(saved.sourceHost, "app.example.com");
  assert.equal(env.el("notice").textContent, "Saved “app.example.com”.");
});

test("browser-internal pages cannot be a destination", async () => {
  const env = createPopupEnv({ ...openProject, activeTab: tabs.internal });
  await env.open();

  assert.equal(env.el("notice").textContent, "The destination must be a regular http/https page.");
  assert.equal(env.el("sync").disabled, true);
});

test("a preview that matches the project pattern is ready to sync", async () => {
  const env = createPopupEnv(openProject);
  await env.open();

  assert.equal(env.el("notice").dataset.tone, "ready");
  assert.equal(env.el("sync").disabled, false);
  assert.equal(env.el("sync").textContent, "Sync 3 data types to this site");
  assert.equal(
    env.el("syncPlan").textContent,
    "From: live session at my-app.vercel.app → To: my-app-abc-team.vercel.app · Copy: Cookies, Local Storage, Session Storage · Replaces existing Local Storage and Session Storage in the destination",
  );
  assert.equal(env.el("riskAck").hidden, true);
});

test("syncing copies the cookies, reloads the destination and closes the popup", async () => {
  const env = createPopupEnv(openProject);
  await env.open();
  await env.el("sync").click();

  assert.equal(env.log.cookiesSet.length, 1);
  assert.equal(env.log.cookiesSet[0].url, "https://my-app-abc-team.vercel.app/");
  assert.deepEqual(env.log.reloaded, [tabs.preview.id]);
  assert.equal(env.log.closed, 1);
  assert.deepEqual(env.log.requested, [
    ["https://my-app-abc-team.vercel.app/*", "https://my-app.vercel.app/*"],
  ]);
});

test("another owner's site on the same platform needs a confirmation first", async () => {
  const env = createPopupEnv({ ...openProject, activeTab: tabs.stranger });
  await env.open();

  assert.equal(env.el("riskAck").hidden, false);
  assert.equal(env.el("sync").disabled, true);
  assert.equal(env.el("notice").dataset.tone, "error");

  env.el("riskAckBox").checked = true;
  await env.el("riskAckBox").dispatch("change");
  await env.settle();

  assert.equal(env.el("sync").disabled, false);
  assert.equal(env.el("riskAckBox").checked, true);
});

test("a site on another domain needs a confirmation too", async () => {
  const env = createPopupEnv({ ...openProject, activeTab: tabs.example });
  await env.open();

  assert.equal(env.el("riskAck").hidden, false);
  assert.equal(env.el("sync").disabled, true);
});

test("a saved persona can sync without the source tab being open", async () => {
  const env = createPopupEnv({
    projects: [project],
    activeProjectId: project.id,
    personas: { [project.id]: { activePersonaId: persona.id, personas: [persona] } },
    activeTab: tabs.preview,
  });
  await env.open();

  assert.equal(env.el("sourceState").textContent, "Saved persona ready · Admin");
  assert.equal(env.el("sync").disabled, false);
  assert.match(env.el("syncPlan").textContent, /^From: saved persona “Admin” → To:/);
  assert.equal(
    env.el("personaState").textContent.split(" saved locally")[0],
    "“Admin” is the selected source · 1 cookie and 1 storage item",
  );
});

test("syncing is blocked until a source tab or persona exists", async () => {
  const env = createPopupEnv({
    projects: [project],
    activeProjectId: project.id,
    activeTab: tabs.preview,
  });
  await env.open();

  assert.equal(env.el("sync").disabled, true);
  assert.equal(env.el("openSource").hidden, false);
  assert.equal(
    env.el("notice").textContent,
    "Keep the selected project's source tab open, then return here.",
  );
});

test("choosing no data types disables syncing", async () => {
  const none = { cookies: false, localStorage: false, sessionStorage: false };
  const env = createPopupEnv({ ...openProject, projects: [{ ...project, syncOptions: none }] });
  await env.open();

  assert.equal(env.el("sync").disabled, true);
  assert.equal(env.el("sync").textContent, "Choose data to sync");
  assert.equal(env.el("notice").textContent, "Choose at least one data type in What to copy.");
});

test("changing what to copy is saved with the project", async () => {
  const env = createPopupEnv(openProject);
  await env.open();

  env.el("copyCookies").checked = false;
  await env.el("copyCookies").dispatch("change");
  await env.settle();

  assert.deepEqual(env.store.sync.projects[0].syncOptions, {
    cookies: false,
    localStorage: true,
    sessionStorage: true,
  });
  assert.equal(env.el("sync").textContent, "Sync 2 data types to this site");
});

test("saving a persona reports counts with the right plurals", async () => {
  const env = createPopupEnv(openProject);
  await env.open();

  env.el("personaName").value = "Member";
  await env.el("capturePersona").click();

  assert.equal(
    env.el("notice").textContent,
    "Saved “Member” with 1 cookie and 0 storage items in this Chrome profile.",
  );
  const vault = env.store.local["persona-vault-v1"].projects[project.id];
  assert.equal(vault.personas[0].label, "Member");
});

test("deleting a project also removes its saved personas", async () => {
  const env = createPopupEnv({
    ...openProject,
    personas: { [project.id]: { activePersonaId: persona.id, personas: [persona] } },
  });
  await env.open();
  await env.el("deleteProject").click();

  assert.deepEqual(env.store.sync.projects, []);
  assert.equal(project.id in env.store.local["persona-vault-v1"].projects, false);
  assert.equal(env.el("notice").textContent, "Deleted “My app”.");
});
