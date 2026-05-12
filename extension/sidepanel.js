// Side panel UI controller. Owns the queue state and orchestrates the
// background worker + content script.

import {
  DEFAULT_PROMPT_SELECTORS,
  DEFAULT_GENERATE_SELECTORS,
  DEFAULT_IMAGE_SELECTORS,
  DEFAULT_FILENAME_TEMPLATE,
  DEFAULT_SETTINGS,
} from "./modules/defaults.js";
import {
  parsePrompts,
  makeQueueItem,
  renderFilename,
  extFromUrl,
  fileIdFromUrl,
} from "./modules/queue.js";
import {
  readSettings,
  writeSettings,
  readLibrary,
  appendLibrary,
  clearLibrary,
  onStorageChanged,
} from "./modules/storage.js";

const $ = (id) => document.getElementById(id);

const ui = {
  versionLabel: $("versionLabel"),
  statusValue: $("statusValue"),
  tabValue: $("tabValue"),
  lastCheckValue: $("lastCheckValue"),
  detectBtn: $("detectBtn"),
  promptInput: $("promptInput"),
  promptFile: $("promptFile"),
  clearPromptsBtn: $("clearPromptsBtn"),
  promptCount: $("promptCount"),
  splitMode: $("splitMode"),
  delayInput: $("delayInput"),
  timeoutInput: $("timeoutInput"),
  autoDownload: $("autoDownload"),
  autoRetry: $("autoRetry"),
  startBtn: $("startBtn"),
  pauseBtn: $("pauseBtn"),
  stopBtn: $("stopBtn"),
  queueList: $("queueList"),
  queueSummary: $("queueSummary"),
  logBody: $("logBody"),
  clearLogBtn: $("clearLogBtn"),
  librarySummary: $("librarySummary"),
  libraryList: $("libraryList"),
  clearLibraryBtn: $("clearLibraryBtn"),
  promptSelector: $("promptSelector"),
  generateSelector: $("generateSelector"),
  imageSelector: $("imageSelector"),
  filenameTemplate: $("filenameTemplate"),
  promptSelectorDefault: $("promptSelectorDefault"),
  generateSelectorDefault: $("generateSelectorDefault"),
  imageSelectorDefault: $("imageSelectorDefault"),
  saveSettingsBtn: $("saveSettingsBtn"),
  resetSettingsBtn: $("resetSettingsBtn"),
};

const state = {
  queue: [],
  running: false,
  paused: false,
  stopRequested: false,
  settings: { ...DEFAULT_SETTINGS },
};

// ---------- INIT ----------------------------------------------------------

async function init() {
  ui.versionLabel.textContent = `v${chrome.runtime.getManifest().version}`;

  ui.promptSelectorDefault.textContent = `Default: ${DEFAULT_PROMPT_SELECTORS}`;
  ui.generateSelectorDefault.textContent = `Default: ${DEFAULT_GENERATE_SELECTORS}`;
  ui.imageSelectorDefault.textContent = `Default: ${DEFAULT_IMAGE_SELECTORS}`;

  state.settings = await readSettings(DEFAULT_SETTINGS);
  hydrateSettings(state.settings);

  await refreshLibrary();
  await refreshTabInfo();
  await detect({ silent: true });

  wireEvents();
}

function hydrateSettings(s) {
  ui.promptSelector.value = s.promptSelector || "";
  ui.generateSelector.value = s.generateSelector || "";
  ui.imageSelector.value = s.imageSelector || "";
  ui.filenameTemplate.value = s.filenameTemplate || DEFAULT_FILENAME_TEMPLATE;
  ui.delayInput.value = String(s.delaySeconds ?? 3);
  ui.timeoutInput.value = String(s.timeoutSeconds ?? 180);
  ui.autoDownload.checked = !!s.autoDownload;
  ui.autoRetry.checked = !!s.autoRetry;
  ui.splitMode.value = s.splitMode || "line";
}

function wireEvents() {
  // Tabs
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => activateTab(btn.dataset.tab));
  });

  // Prompt area
  ui.promptInput.addEventListener("input", () => updatePromptCount());
  ui.promptFile.addEventListener("change", onPromptFileSelected);
  ui.clearPromptsBtn.addEventListener("click", () => {
    ui.promptInput.value = "";
    updatePromptCount();
  });
  ui.splitMode.addEventListener("change", () => updatePromptCount());

  // Detection
  ui.detectBtn.addEventListener("click", () => detect());

  // Run controls
  ui.startBtn.addEventListener("click", onStart);
  ui.pauseBtn.addEventListener("click", onPauseResume);
  ui.stopBtn.addEventListener("click", onStop);

  // Settings
  ui.saveSettingsBtn.addEventListener("click", onSaveSettings);
  ui.resetSettingsBtn.addEventListener("click", onResetSettings);

  // Log + library
  ui.clearLogBtn.addEventListener("click", () => {
    ui.logBody.textContent = "";
  });
  ui.clearLibraryBtn.addEventListener("click", async () => {
    await clearLibrary();
    await chrome.runtime.sendMessage({ type: "clearDownloadCache" }).catch(() => {});
    await refreshLibrary();
  });
  onStorageChanged("library", () => refreshLibrary());

  // Stay aware of tab changes
  chrome.tabs.onActivated.addListener(() => refreshTabInfo());
}

function activateTab(name) {
  document.querySelectorAll(".tab").forEach((btn) => {
    const active = btn.dataset.tab === name;
    btn.classList.toggle("tab--active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".panel").forEach((p) => {
    p.classList.toggle("panel--active", p.dataset.panel === name);
  });
}

// ---------- PROMPT INGEST -------------------------------------------------

function updatePromptCount() {
  const prompts = parsePrompts(ui.promptInput.value, ui.splitMode.value);
  ui.promptCount.textContent = `${prompts.length} prompt${prompts.length === 1 ? "" : "s"}`;
}

async function onPromptFileSelected(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  const text = await file.text();
  ui.promptInput.value = text;
  updatePromptCount();
  e.target.value = "";
}

// ---------- DETECTION -----------------------------------------------------

async function refreshTabInfo() {
  const stored = await chrome.storage.local.get(["lastLeonardoTabId", "lastLeonardoUrl"]);
  if (stored.lastLeonardoTabId != null && stored.lastLeonardoUrl) {
    ui.tabValue.textContent = stored.lastLeonardoUrl.replace("https://app.leonardo.ai", "");
  } else {
    ui.tabValue.textContent = "Not detected";
  }
}

async function detect({ silent = false } = {}) {
  ui.statusValue.textContent = "Detecting…";
  try {
    await chrome.runtime.sendMessage({ type: "ensureLeonardoTab", focus: !silent });
    const res = await chrome.runtime.sendMessage({
      type: "detectReadiness",
      settings: state.settings,
    });
    ui.lastCheckValue.textContent = new Date().toLocaleTimeString();
    await refreshTabInfo();
    if (!res?.ok) {
      ui.statusValue.textContent = "Detect failed";
      log("[detect] " + (res?.error || "unknown error"));
      return;
    }
    if (!res.onGenPage) {
      ui.statusValue.textContent = "Wrong page";
      log("[detect] Leonardo tab is open but not on the image-generation route.");
      return;
    }
    if (!res.ready) {
      ui.statusValue.textContent = "UI not found";
      log(
        `[detect] prompt=${res.promptFound ? "ok" : "missing"} generate=${
          res.generateFound ? "ok" : "missing"
        } — try overriding selectors in Settings.`,
      );
      return;
    }
    ui.statusValue.textContent = "Ready";
    if (!silent) log("[detect] Leonardo UI ready.");
  } catch (err) {
    ui.statusValue.textContent = "Detect error";
    log("[detect] " + (err?.message || err));
  }
}

// ---------- QUEUE RENDER --------------------------------------------------

function renderQueue() {
  ui.queueList.innerHTML = "";
  for (const item of state.queue) {
    const li = document.createElement("li");
    li.className = "queue__item";

    const dot = document.createElement("span");
    dot.className = `queue__status queue__status--${item.status}`;
    li.appendChild(dot);

    const prompt = document.createElement("span");
    prompt.className = "queue__prompt";
    prompt.textContent = item.prompt;
    prompt.title = item.prompt;
    li.appendChild(prompt);

    const meta = document.createElement("span");
    meta.className = "queue__meta";
    if (item.status === "done") meta.textContent = `${item.imageUrls.length} img`;
    else if (item.status === "failed") meta.textContent = item.error || "failed";
    else meta.textContent = item.status;
    li.appendChild(meta);

    if (item.status === "failed") {
      const retry = document.createElement("button");
      retry.className = "queue__retry";
      retry.textContent = "retry";
      retry.addEventListener("click", () => retryItem(item.id));
      li.appendChild(retry);
    }

    ui.queueList.appendChild(li);
  }
  const done = state.queue.filter((i) => i.status === "done").length;
  const failed = state.queue.filter((i) => i.status === "failed").length;
  const total = state.queue.length;
  ui.queueSummary.textContent = total ? `${done}/${total} done · ${failed} failed` : "—";
}

function log(line) {
  const stamp = new Date().toLocaleTimeString();
  ui.logBody.textContent += `[${stamp}] ${line}\n`;
  ui.logBody.scrollTop = ui.logBody.scrollHeight;
}

// ---------- RUN LOOP ------------------------------------------------------

async function onStart() {
  const prompts = parsePrompts(ui.promptInput.value, ui.splitMode.value);
  if (!prompts.length) {
    log("[run] No prompts to queue.");
    return;
  }

  // Persist current UI values into settings so the run uses them.
  state.settings = await readSettingsFromUi();
  await writeSettings(state.settings);

  state.queue = prompts.map((p, i) => makeQueueItem(p, i));
  state.running = true;
  state.paused = false;
  state.stopRequested = false;
  toggleRunningControls(true);
  ui.statusValue.textContent = "Running";
  renderQueue();
  log(`[run] Starting with ${prompts.length} prompt(s).`);

  await runLoop();

  state.running = false;
  toggleRunningControls(false);
  if (state.stopRequested) {
    ui.statusValue.textContent = "Stopped";
    log("[run] Stopped by user.");
  } else {
    const failed = state.queue.filter((i) => i.status === "failed").length;
    ui.statusValue.textContent = failed ? `Done (${failed} failed)` : "Completed";
    log(`[run] Done. ${failed} failure(s).`);
  }
}

async function runLoop() {
  await chrome.runtime.sendMessage({ type: "ensureLeonardoTab", focus: false });

  for (const item of state.queue) {
    if (state.stopRequested) break;
    while (state.paused && !state.stopRequested) {
      await new Promise((r) => setTimeout(r, 500));
    }
    if (state.stopRequested) break;

    await runSingle(item);
    renderQueue();

    if (state.stopRequested) break;
    const delay = Number(state.settings.delaySeconds) || 0;
    if (delay > 0) {
      log(`[run] Sleeping ${delay}s before next prompt…`);
      await sleepInterruptible(delay * 1000);
    }
  }
}

async function runSingle(item) {
  item.status = "running";
  item.startedAt = Date.now();
  item.attempts += 1;
  renderQueue();
  log(`[run] Submitting: ${item.prompt.slice(0, 80)}${item.prompt.length > 80 ? "…" : ""}`);

  let submit;
  try {
    submit = await chrome.runtime.sendMessage({
      type: "submitPrompt",
      prompt: item.prompt,
      settings: state.settings,
    });
  } catch (err) {
    submit = { ok: false, error: String(err?.message ?? err) };
  }
  if (!submit?.ok) {
    return failItem(item, submit?.error || "submit failed");
  }

  let waitRes;
  try {
    waitRes = await chrome.runtime.sendMessage({
      type: "waitForCompletion",
      baseline: submit.baseline || [],
      timeoutSeconds: Number(state.settings.timeoutSeconds) || 180,
      settings: state.settings,
    });
  } catch (err) {
    waitRes = { ok: false, error: String(err?.message ?? err) };
  }
  if (!waitRes?.ok) {
    if (state.settings.autoRetry && item.attempts < 2) {
      log(`[run] retry after wait failure: ${waitRes?.error || "unknown"}`);
      return runSingle(item);
    }
    return failItem(item, waitRes?.error || "wait failed");
  }

  item.imageUrls = waitRes.imageUrls || [];
  log(`[run] Got ${item.imageUrls.length} image(s).`);

  if (state.settings.autoDownload && item.imageUrls.length) {
    await downloadAll(item);
  } else if (item.imageUrls.length) {
    await appendLibrary(
      item.imageUrls.map((url) => ({
        url,
        prompt: item.prompt,
        savedAt: Date.now(),
        fileId: fileIdFromUrl(url),
      })),
    );
  }

  item.status = "done";
  item.finishedAt = Date.now();
}

async function downloadAll(item) {
  const newEntries = [];
  for (let idx = 0; idx < item.imageUrls.length; idx++) {
    const url = item.imageUrls[idx];
    const fileId = fileIdFromUrl(url);
    const ext = extFromUrl(url);
    const filename = renderFilename(
      state.settings.filenameTemplate || DEFAULT_FILENAME_TEMPLATE,
      { prompt: item.prompt, idx: idx + 1, fileId, ext },
    );
    const res = await chrome.runtime
      .sendMessage({
        type: "downloadImage",
        payload: { url, filename, fileId },
      })
      .catch((err) => ({ ok: false, error: String(err?.message ?? err) }));
    if (!res?.ok) {
      log(`[download] Failed: ${res?.error || "unknown"}`);
    } else if (res.skipped) {
      log(`[download] Skipped duplicate (fileId ${fileId}).`);
    } else {
      log(`[download] Saved → ${filename}`);
    }
    newEntries.push({
      url,
      prompt: item.prompt,
      savedAt: Date.now(),
      fileId,
      filename,
    });
  }
  await appendLibrary(newEntries);
}

function failItem(item, error) {
  item.status = "failed";
  item.error = error;
  item.finishedAt = Date.now();
  log(`[run] Failed: ${error}`);
}

function onPauseResume() {
  state.paused = !state.paused;
  ui.pauseBtn.textContent = state.paused ? "Resume" : "Pause";
  log(state.paused ? "[run] Paused." : "[run] Resumed.");
}

function onStop() {
  state.stopRequested = true;
  state.paused = false;
  log("[run] Stop requested.");
}

function toggleRunningControls(running) {
  ui.startBtn.disabled = running;
  ui.pauseBtn.disabled = !running;
  ui.stopBtn.disabled = !running;
  ui.pauseBtn.textContent = "Pause";
}

async function retryItem(id) {
  const item = state.queue.find((i) => i.id === id);
  if (!item) return;
  item.status = "queued";
  item.error = null;
  renderQueue();
  if (!state.running) {
    state.running = true;
    state.stopRequested = false;
    toggleRunningControls(true);
    ui.statusValue.textContent = "Running";
    await runSingle(item);
    renderQueue();
    state.running = false;
    toggleRunningControls(false);
    ui.statusValue.textContent = "Idle";
  }
}

function sleepInterruptible(ms) {
  return new Promise((resolve) => {
    const start = Date.now();
    const tick = () => {
      if (state.stopRequested) return resolve();
      if (Date.now() - start >= ms) return resolve();
      setTimeout(tick, 200);
    };
    tick();
  });
}

// ---------- SETTINGS ------------------------------------------------------

async function readSettingsFromUi() {
  return {
    promptSelector: ui.promptSelector.value.trim(),
    generateSelector: ui.generateSelector.value.trim(),
    imageSelector: ui.imageSelector.value.trim(),
    filenameTemplate: ui.filenameTemplate.value.trim() || DEFAULT_FILENAME_TEMPLATE,
    delaySeconds: clampNumber(ui.delayInput.value, 0, 600, 3),
    timeoutSeconds: clampNumber(ui.timeoutInput.value, 10, 1800, 180),
    autoDownload: ui.autoDownload.checked,
    autoRetry: ui.autoRetry.checked,
    splitMode: ui.splitMode.value,
  };
}

function clampNumber(raw, min, max, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

async function onSaveSettings() {
  state.settings = await readSettingsFromUi();
  await writeSettings(state.settings);
  log("[settings] Saved.");
}

async function onResetSettings() {
  state.settings = { ...DEFAULT_SETTINGS };
  hydrateSettings(state.settings);
  await writeSettings(state.settings);
  log("[settings] Reset to defaults.");
}

// ---------- LIBRARY -------------------------------------------------------

async function refreshLibrary() {
  const items = await readLibrary();
  ui.librarySummary.textContent = items.length
    ? `${items.length} image(s) tracked`
    : "No images downloaded yet.";
  ui.libraryList.innerHTML = "";
  for (const it of items.slice(0, 60)) {
    const li = document.createElement("li");
    li.className = "library__item";
    const img = document.createElement("img");
    img.loading = "lazy";
    img.src = it.url;
    img.alt = it.prompt || "";
    li.appendChild(img);
    const p = document.createElement("span");
    p.className = "library__prompt";
    p.textContent = it.prompt || "";
    p.title = it.prompt || "";
    li.appendChild(p);
    ui.libraryList.appendChild(li);
  }
}

// ---------- BOOT ----------------------------------------------------------

init().catch((err) => {
  console.error("[leonardo-image-auto] init failed", err);
  ui.statusValue.textContent = "Init error";
});
