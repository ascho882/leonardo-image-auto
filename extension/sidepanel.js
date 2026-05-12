// Side panel UI controller. Owns the queue state and orchestrates the
// background worker + content script.
//
// The panel has two run lanes (Image and Video). They share all run-loop
// logic; the differences are encoded in each lane's `mode` and an optional
// `targetUrl` (the URL the background should make sure the Leonardo tab is
// on before running). Each lane has its own DOM elements for prompt input,
// run controls, queue, log, and status card.

import {
  DEFAULT_PROMPT_SELECTORS,
  DEFAULT_GENERATE_SELECTORS,
  DEFAULT_IMAGE_SELECTORS,
  DEFAULT_VIDEO_SELECTORS,
  DEFAULT_VIDEO_URL,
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

// ---------- LANES ---------------------------------------------------------

function makeLane({ id, mode, ids, targetUrlFn, defaultTimeout }) {
  return {
    id,
    mode,
    targetUrlFn,
    defaultTimeout,
    state: {
      queue: [],
      running: false,
      paused: false,
      stopRequested: false,
    },
    ui: {
      statusValue: $(ids.statusValue),
      tabValue: $(ids.tabValue),
      lastCheckValue: $(ids.lastCheckValue),
      detectBtn: $(ids.detectBtn),
      promptInput: $(ids.promptInput),
      promptFile: $(ids.promptFile),
      clearPromptsBtn: $(ids.clearPromptsBtn),
      promptCount: $(ids.promptCount),
      delayInput: $(ids.delayInput),
      timeoutInput: $(ids.timeoutInput),
      startBtn: $(ids.startBtn),
      pauseBtn: $(ids.pauseBtn),
      stopBtn: $(ids.stopBtn),
      queueList: $(ids.queueList),
      queueSummary: $(ids.queueSummary),
      logBody: $(ids.logBody),
      clearLogBtn: $(ids.clearLogBtn),
    },
  };
}

const imageLane = makeLane({
  id: "image",
  mode: "image",
  defaultTimeout: 180,
  targetUrlFn: () => null, // background defaults to /image-generation
  ids: {
    statusValue: "statusValue",
    tabValue: "tabValue",
    lastCheckValue: "lastCheckValue",
    detectBtn: "detectBtn",
    promptInput: "promptInput",
    promptFile: "promptFile",
    clearPromptsBtn: "clearPromptsBtn",
    promptCount: "promptCount",
    delayInput: "delayInput",
    timeoutInput: "timeoutInput",
    startBtn: "startBtn",
    pauseBtn: "pauseBtn",
    stopBtn: "stopBtn",
    queueList: "queueList",
    queueSummary: "queueSummary",
    logBody: "logBody",
    clearLogBtn: "clearLogBtn",
  },
});

const videoLane = makeLane({
  id: "video",
  mode: "video",
  defaultTimeout: 600,
  targetUrlFn: () => state.settings.videoUrl?.trim() || DEFAULT_VIDEO_URL,
  ids: {
    statusValue: "videoStatusValue",
    tabValue: "videoTabValue",
    lastCheckValue: "videoLastCheckValue",
    detectBtn: "videoDetectBtn",
    promptInput: "videoPromptInput",
    promptFile: "videoPromptFile",
    clearPromptsBtn: "videoClearPromptsBtn",
    promptCount: "videoPromptCount",
    delayInput: "videoDelayInput",
    timeoutInput: "videoTimeoutInput",
    startBtn: "videoStartBtn",
    pauseBtn: "videoPauseBtn",
    stopBtn: "videoStopBtn",
    queueList: "videoQueueList",
    queueSummary: "videoQueueSummary",
    logBody: "videoLogBody",
    clearLogBtn: "videoClearLogBtn",
  },
});

const lanes = { image: imageLane, video: videoLane };

const sharedUi = {
  versionLabel: $("versionLabel"),
  splitMode: $("splitMode"),
  autoDownload: $("autoDownload"),
  autoRetry: $("autoRetry"),
  librarySummary: $("librarySummary"),
  libraryList: $("libraryList"),
  clearLibraryBtn: $("clearLibraryBtn"),
  promptSelector: $("promptSelector"),
  generateSelector: $("generateSelector"),
  imageSelector: $("imageSelector"),
  videoSelector: $("videoSelector"),
  videoUrl: $("videoUrl"),
  filenameTemplate: $("filenameTemplate"),
  promptSelectorDefault: $("promptSelectorDefault"),
  generateSelectorDefault: $("generateSelectorDefault"),
  imageSelectorDefault: $("imageSelectorDefault"),
  videoSelectorDefault: $("videoSelectorDefault"),
  videoUrlDefault: $("videoUrlDefault"),
  saveSettingsBtn: $("saveSettingsBtn"),
  resetSettingsBtn: $("resetSettingsBtn"),
  openVideoGenBtn: $("openVideoGenBtn"),
};

const state = {
  settings: { ...DEFAULT_SETTINGS },
};

// ---------- INIT ----------------------------------------------------------

async function init() {
  sharedUi.versionLabel.textContent = `v${chrome.runtime.getManifest().version}`;

  sharedUi.promptSelectorDefault.textContent = `Default: ${DEFAULT_PROMPT_SELECTORS}`;
  sharedUi.generateSelectorDefault.textContent = `Default: ${DEFAULT_GENERATE_SELECTORS}`;
  sharedUi.imageSelectorDefault.textContent = `Default: ${DEFAULT_IMAGE_SELECTORS}`;
  sharedUi.videoSelectorDefault.textContent = `Default: ${DEFAULT_VIDEO_SELECTORS}`;
  sharedUi.videoUrlDefault.textContent = `Default: ${DEFAULT_VIDEO_URL}`;

  state.settings = await readSettings(DEFAULT_SETTINGS);
  hydrateSettings(state.settings);

  await refreshLibrary();
  await refreshTabInfo();
  // Silent detection per lane so users see initial state.
  await detect(imageLane, { silent: true });

  wireEvents();
}

function hydrateSettings(s) {
  sharedUi.promptSelector.value = s.promptSelector || "";
  sharedUi.generateSelector.value = s.generateSelector || "";
  sharedUi.imageSelector.value = s.imageSelector || "";
  sharedUi.videoSelector.value = s.videoSelector || "";
  sharedUi.videoUrl.value = s.videoUrl || "";
  sharedUi.filenameTemplate.value = s.filenameTemplate || DEFAULT_FILENAME_TEMPLATE;
  imageLane.ui.delayInput.value = String(s.delaySeconds ?? 3);
  imageLane.ui.timeoutInput.value = String(s.timeoutSeconds ?? 180);
  videoLane.ui.delayInput.value = String(s.delaySeconds ?? 3);
  videoLane.ui.timeoutInput.value = String(s.videoTimeoutSeconds ?? 600);
  sharedUi.autoDownload.checked = !!s.autoDownload;
  sharedUi.autoRetry.checked = !!s.autoRetry;
  sharedUi.splitMode.value = s.splitMode || "line";
}

function wireEvents() {
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => activateTab(btn.dataset.tab));
  });

  for (const lane of Object.values(lanes)) {
    lane.ui.promptInput.addEventListener("input", () => updatePromptCount(lane));
    lane.ui.promptFile.addEventListener("change", (e) => onPromptFileSelected(lane, e));
    lane.ui.clearPromptsBtn.addEventListener("click", () => {
      lane.ui.promptInput.value = "";
      updatePromptCount(lane);
    });
    lane.ui.detectBtn.addEventListener("click", () => detect(lane));
    lane.ui.startBtn.addEventListener("click", () => onStart(lane));
    lane.ui.pauseBtn.addEventListener("click", () => onPauseResume(lane));
    lane.ui.stopBtn.addEventListener("click", () => onStop(lane));
    lane.ui.clearLogBtn.addEventListener("click", () => {
      lane.ui.logBody.textContent = "";
    });
  }

  sharedUi.splitMode.addEventListener("change", () => {
    updatePromptCount(imageLane);
    updatePromptCount(videoLane);
  });

  sharedUi.openVideoGenBtn.addEventListener("click", onOpenVideoGenerator);

  sharedUi.saveSettingsBtn.addEventListener("click", onSaveSettings);
  sharedUi.resetSettingsBtn.addEventListener("click", onResetSettings);

  sharedUi.clearLibraryBtn.addEventListener("click", async () => {
    await clearLibrary();
    await chrome.runtime.sendMessage({ type: "clearDownloadCache" }).catch(() => {});
    await refreshLibrary();
  });
  onStorageChanged("library", () => refreshLibrary());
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

function updatePromptCount(lane) {
  const prompts = parsePrompts(lane.ui.promptInput.value, sharedUi.splitMode.value);
  lane.ui.promptCount.textContent = `${prompts.length} prompt${prompts.length === 1 ? "" : "s"}`;
}

async function onPromptFileSelected(lane, e) {
  const file = e.target.files?.[0];
  if (!file) return;
  const text = await file.text();
  lane.ui.promptInput.value = text;
  updatePromptCount(lane);
  e.target.value = "";
}

// ---------- DETECTION -----------------------------------------------------

async function refreshTabInfo() {
  const stored = await chrome.storage.local.get(["lastLeonardoTabId", "lastLeonardoUrl"]);
  const label = stored.lastLeonardoUrl
    ? stored.lastLeonardoUrl.replace("https://app.leonardo.ai", "")
    : "Not detected";
  imageLane.ui.tabValue.textContent = label;
  videoLane.ui.tabValue.textContent = label;
}

async function detect(lane, { silent = false } = {}) {
  lane.ui.statusValue.textContent = "Detecting…";
  try {
    const targetUrl = lane.targetUrlFn();
    await chrome.runtime.sendMessage({
      type: "ensureLeonardoTab",
      focus: !silent,
      targetUrl,
    });
    const res = await chrome.runtime.sendMessage({
      type: "detectReadiness",
      settings: state.settings,
      mode: lane.mode,
      targetUrl,
    });
    lane.ui.lastCheckValue.textContent = new Date().toLocaleTimeString();
    await refreshTabInfo();
    if (!res?.ok) {
      lane.ui.statusValue.textContent = "Detect failed";
      log(lane, "[detect] " + (res?.error || "unknown error"));
      return;
    }
    if (!res.onGenPage) {
      lane.ui.statusValue.textContent = "Wrong page";
      log(
        lane,
        `[detect] Leonardo tab is on '${res.pageKind || "other"}' — not the ${lane.mode} route.`,
      );
      return;
    }
    if (!res.ready) {
      lane.ui.statusValue.textContent = "UI not found";
      log(
        lane,
        `[detect] prompt=${res.promptFound ? "ok" : "missing"} generate=${
          res.generateFound ? "ok" : "missing"
        } — try overriding selectors in Settings.`,
      );
      return;
    }
    lane.ui.statusValue.textContent = "Ready";
    if (!silent) log(lane, `[detect] Leonardo ${lane.mode} UI ready.`);
  } catch (err) {
    lane.ui.statusValue.textContent = "Detect error";
    log(lane, "[detect] " + (err?.message || err));
  }
}

// ---------- QUEUE RENDER --------------------------------------------------

function renderQueue(lane) {
  lane.ui.queueList.innerHTML = "";
  for (const item of lane.state.queue) {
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
    if (item.status === "done") {
      const unit = lane.mode === "video" ? "vid" : "img";
      meta.textContent = `${item.imageUrls.length} ${unit}`;
    } else if (item.status === "failed") {
      meta.textContent = item.error || "failed";
    } else {
      meta.textContent = item.status;
    }
    li.appendChild(meta);

    if (item.status === "failed") {
      const retry = document.createElement("button");
      retry.className = "queue__retry";
      retry.textContent = "retry";
      retry.addEventListener("click", () => retryItem(lane, item.id));
      li.appendChild(retry);
    }

    lane.ui.queueList.appendChild(li);
  }
  const done = lane.state.queue.filter((i) => i.status === "done").length;
  const failed = lane.state.queue.filter((i) => i.status === "failed").length;
  const total = lane.state.queue.length;
  lane.ui.queueSummary.textContent = total
    ? `${done}/${total} done · ${failed} failed`
    : "—";
}

function log(lane, line) {
  const stamp = new Date().toLocaleTimeString();
  lane.ui.logBody.textContent += `[${stamp}] ${line}\n`;
  lane.ui.logBody.scrollTop = lane.ui.logBody.scrollHeight;
}

// ---------- RUN LOOP ------------------------------------------------------

async function onStart(lane) {
  const prompts = parsePrompts(lane.ui.promptInput.value, sharedUi.splitMode.value);
  if (!prompts.length) {
    log(lane, "[run] No prompts to queue.");
    return;
  }

  // Persist current UI values into settings so the run uses them.
  state.settings = await readSettingsFromUi();
  await writeSettings(state.settings);

  lane.state.queue = prompts.map((p, i) => makeQueueItem(p, i));
  lane.state.running = true;
  lane.state.paused = false;
  lane.state.stopRequested = false;
  toggleRunningControls(lane, true);
  lane.ui.statusValue.textContent = "Running";
  renderQueue(lane);
  log(lane, `[run] Starting with ${prompts.length} prompt(s).`);

  await runLoop(lane);

  lane.state.running = false;
  toggleRunningControls(lane, false);
  if (lane.state.stopRequested) {
    lane.ui.statusValue.textContent = "Stopped";
    log(lane, "[run] Stopped by user.");
  } else {
    const failed = lane.state.queue.filter((i) => i.status === "failed").length;
    lane.ui.statusValue.textContent = failed ? `Done (${failed} failed)` : "Completed";
    log(lane, `[run] Done. ${failed} failure(s).`);
  }
}

async function runLoop(lane) {
  await chrome.runtime.sendMessage({
    type: "ensureLeonardoTab",
    focus: false,
    targetUrl: lane.targetUrlFn(),
  });

  for (const item of lane.state.queue) {
    if (lane.state.stopRequested) break;
    while (lane.state.paused && !lane.state.stopRequested) {
      await new Promise((r) => setTimeout(r, 500));
    }
    if (lane.state.stopRequested) break;

    await runSingle(lane, item);
    renderQueue(lane);

    if (lane.state.stopRequested) break;
    const delay = Number(laneDelaySeconds(lane)) || 0;
    if (delay > 0) {
      log(lane, `[run] Sleeping ${delay}s before next prompt…`);
      await sleepInterruptible(lane, delay * 1000);
    }
  }
}

function laneDelaySeconds(lane) {
  return clampNumber(lane.ui.delayInput.value, 0, 600, 3);
}

function laneTimeoutSeconds(lane) {
  return clampNumber(lane.ui.timeoutInput.value, 10, 3600, lane.defaultTimeout);
}

async function runSingle(lane, item) {
  item.status = "running";
  item.startedAt = Date.now();
  item.attempts += 1;
  renderQueue(lane);
  log(
    lane,
    `[run] Submitting: ${item.prompt.slice(0, 80)}${item.prompt.length > 80 ? "…" : ""}`,
  );

  const targetUrl = lane.targetUrlFn();

  let submit;
  try {
    submit = await chrome.runtime.sendMessage({
      type: "submitPrompt",
      prompt: item.prompt,
      settings: state.settings,
      mode: lane.mode,
      targetUrl,
    });
  } catch (err) {
    submit = { ok: false, error: String(err?.message ?? err) };
  }
  if (!submit?.ok) {
    return failItem(lane, item, submit?.error || "submit failed");
  }

  let waitRes;
  try {
    waitRes = await chrome.runtime.sendMessage({
      type: "waitForCompletion",
      baseline: submit.baseline || [],
      timeoutSeconds: laneTimeoutSeconds(lane),
      settings: state.settings,
      mode: lane.mode,
      targetUrl,
    });
  } catch (err) {
    waitRes = { ok: false, error: String(err?.message ?? err) };
  }
  if (!waitRes?.ok) {
    if (state.settings.autoRetry && item.attempts < 2) {
      log(lane, `[run] retry after wait failure: ${waitRes?.error || "unknown"}`);
      return runSingle(lane, item);
    }
    return failItem(lane, item, waitRes?.error || "wait failed");
  }

  item.imageUrls = waitRes.imageUrls || [];
  const unit = lane.mode === "video" ? "video" : "image";
  log(lane, `[run] Got ${item.imageUrls.length} ${unit}(s).`);

  if (state.settings.autoDownload && item.imageUrls.length) {
    await downloadAll(lane, item);
  } else if (item.imageUrls.length) {
    await appendLibrary(
      item.imageUrls.map((url) => ({
        url,
        prompt: item.prompt,
        savedAt: Date.now(),
        fileId: fileIdFromUrl(url),
        mode: lane.mode,
      })),
    );
  }

  item.status = "done";
  item.finishedAt = Date.now();
}

async function downloadAll(lane, item) {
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
      log(lane, `[download] Failed: ${res?.error || "unknown"}`);
    } else if (res.skipped) {
      log(lane, `[download] Skipped duplicate (fileId ${fileId}).`);
    } else {
      log(lane, `[download] Saved → ${filename}`);
    }
    newEntries.push({
      url,
      prompt: item.prompt,
      savedAt: Date.now(),
      fileId,
      filename,
      mode: lane.mode,
    });
  }
  await appendLibrary(newEntries);
}

function failItem(lane, item, error) {
  item.status = "failed";
  item.error = error;
  item.finishedAt = Date.now();
  log(lane, `[run] Failed: ${error}`);
}

function onPauseResume(lane) {
  lane.state.paused = !lane.state.paused;
  lane.ui.pauseBtn.textContent = lane.state.paused ? "Resume" : "Pause";
  log(lane, lane.state.paused ? "[run] Paused." : "[run] Resumed.");
}

function onStop(lane) {
  lane.state.stopRequested = true;
  lane.state.paused = false;
  log(lane, "[run] Stop requested.");
}

function toggleRunningControls(lane, running) {
  lane.ui.startBtn.disabled = running;
  lane.ui.pauseBtn.disabled = !running;
  lane.ui.stopBtn.disabled = !running;
  lane.ui.pauseBtn.textContent = "Pause";
}

async function retryItem(lane, id) {
  const item = lane.state.queue.find((i) => i.id === id);
  if (!item) return;
  item.status = "queued";
  item.error = null;
  renderQueue(lane);
  if (!lane.state.running) {
    lane.state.running = true;
    lane.state.stopRequested = false;
    toggleRunningControls(lane, true);
    lane.ui.statusValue.textContent = "Running";
    await runSingle(lane, item);
    renderQueue(lane);
    lane.state.running = false;
    toggleRunningControls(lane, false);
    lane.ui.statusValue.textContent = "Idle";
  }
}

function sleepInterruptible(lane, ms) {
  return new Promise((resolve) => {
    const start = Date.now();
    const tick = () => {
      if (lane.state.stopRequested) return resolve();
      if (Date.now() - start >= ms) return resolve();
      setTimeout(tick, 200);
    };
    tick();
  });
}

// ---------- VIDEO TAB ACTIONS --------------------------------------------

async function onOpenVideoGenerator() {
  try {
    const targetUrl = videoLane.targetUrlFn();
    await chrome.runtime.sendMessage({
      type: "ensureLeonardoTab",
      focus: true,
      targetUrl,
    });
    log(videoLane, `[video] Navigated Leonardo tab to ${shortUrl(targetUrl)}`);
    // Detect after a short delay to let the page register.
    setTimeout(() => detect(videoLane, { silent: false }), 1500);
  } catch (err) {
    log(videoLane, `[video] Failed to open: ${err?.message || err}`);
  }
}

function shortUrl(url) {
  try {
    const u = new URL(url);
    return u.pathname + (u.search ? "?…" : "");
  } catch {
    return url;
  }
}

// ---------- SETTINGS ------------------------------------------------------

async function readSettingsFromUi() {
  return {
    promptSelector: sharedUi.promptSelector.value.trim(),
    generateSelector: sharedUi.generateSelector.value.trim(),
    imageSelector: sharedUi.imageSelector.value.trim(),
    videoSelector: sharedUi.videoSelector.value.trim(),
    videoUrl: sharedUi.videoUrl.value.trim(),
    filenameTemplate:
      sharedUi.filenameTemplate.value.trim() || DEFAULT_FILENAME_TEMPLATE,
    delaySeconds: clampNumber(imageLane.ui.delayInput.value, 0, 600, 3),
    timeoutSeconds: clampNumber(imageLane.ui.timeoutInput.value, 10, 1800, 180),
    videoTimeoutSeconds: clampNumber(videoLane.ui.timeoutInput.value, 30, 3600, 600),
    autoDownload: sharedUi.autoDownload.checked,
    autoRetry: sharedUi.autoRetry.checked,
    splitMode: sharedUi.splitMode.value,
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
  log(imageLane, "[settings] Saved.");
}

async function onResetSettings() {
  state.settings = { ...DEFAULT_SETTINGS };
  hydrateSettings(state.settings);
  await writeSettings(state.settings);
  log(imageLane, "[settings] Reset to defaults.");
}

// ---------- LIBRARY -------------------------------------------------------

async function refreshLibrary() {
  const items = await readLibrary();
  sharedUi.librarySummary.textContent = items.length
    ? `${items.length} item(s) tracked`
    : "No images downloaded yet.";
  sharedUi.libraryList.innerHTML = "";
  for (const it of items.slice(0, 60)) {
    const li = document.createElement("li");
    li.className = "library__item";
    const isVideo = it.mode === "video" || /\.(mp4|webm|mov)(\?|$)/i.test(it.url);
    const media = isVideo ? document.createElement("video") : document.createElement("img");
    if (isVideo) {
      media.muted = true;
      media.playsInline = true;
      media.preload = "metadata";
      media.controls = true;
    } else {
      media.loading = "lazy";
      media.alt = it.prompt || "";
    }
    media.src = it.url;
    li.appendChild(media);
    const p = document.createElement("span");
    p.className = "library__prompt";
    p.textContent = it.prompt || "";
    p.title = it.prompt || "";
    li.appendChild(p);
    sharedUi.libraryList.appendChild(li);
  }
}

// ---------- BOOT ----------------------------------------------------------

init().catch((err) => {
  console.error("[leonardo-image-auto] init failed", err);
  imageLane.ui.statusValue.textContent = "Init error";
});
