// Background service worker for Leonardo Image Auto.
// Responsibilities:
//   - Open the side panel when the toolbar icon is clicked.
//   - Open the Leonardo image generation page on first install.
//   - Broker messages between the side panel and the content script
//     running on app.leonardo.ai.
//   - Run chrome.downloads.download with file-id deduplication.

const LEONARDO_GENERATE_URL = "https://app.leonardo.ai/image-generation";

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === "install") {
    try {
      await chrome.tabs.create({ url: LEONARDO_GENERATE_URL });
    } catch (err) {
      console.warn("[leonardo-image-auto] could not open Leonardo on install:", err);
    }
  }
  // Make the side panel open whenever the toolbar icon is clicked.
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (err) {
    console.warn("[leonardo-image-auto] could not set panel behavior:", err);
  }
});

chrome.action.onClicked.addListener(async (tab) => {
  if (tab?.windowId != null) {
    try {
      await chrome.sidePanel.open({ windowId: tab.windowId });
    } catch (err) {
      console.warn("[leonardo-image-auto] sidePanel.open failed:", err);
    }
  }
});

// Track the most recent Leonardo tab so the side panel can route commands.
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab?.url?.startsWith("https://app.leonardo.ai/")) {
    await chrome.storage.local.set({ lastLeonardoTabId: tab.id, lastLeonardoUrl: tab.url });
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, _info, tab) => {
  if (tab?.url?.startsWith("https://app.leonardo.ai/")) {
    await chrome.storage.local.set({ lastLeonardoTabId: tab.id, lastLeonardoUrl: tab.url });
  }
});

// Find or create a Leonardo tab to run the queue against. When `targetUrl`
// is provided we navigate the tab there if its current URL doesn't already
// match the relevant Leonardo route (so the Video tab can force the
// /generate?... URL even if the user is currently on /image-generation).
async function ensureLeonardoTab(targetUrl) {
  const fallback = targetUrl || LEONARDO_GENERATE_URL;

  const routeMatches = (url) => {
    if (!url || !targetUrl) return true;
    try {
      const a = new URL(url);
      const b = new URL(targetUrl);
      return a.origin === b.origin && a.pathname === b.pathname;
    } catch {
      return false;
    }
  };

  const stored = await chrome.storage.local.get(["lastLeonardoTabId"]);
  if (stored.lastLeonardoTabId != null) {
    const existing = await chrome.tabs.get(stored.lastLeonardoTabId).catch(() => null);
    if (existing && existing.url?.startsWith("https://app.leonardo.ai/")) {
      if (targetUrl && !routeMatches(existing.url)) {
        const updated = await chrome.tabs.update(existing.id, { url: targetUrl });
        await chrome.storage.local.set({ lastLeonardoTabId: updated.id, lastLeonardoUrl: targetUrl });
        return updated;
      }
      return existing;
    }
  }
  const [match] = await chrome.tabs.query({ url: "https://app.leonardo.ai/*" });
  if (match) {
    if (targetUrl && !routeMatches(match.url)) {
      const updated = await chrome.tabs.update(match.id, { url: targetUrl });
      await chrome.storage.local.set({ lastLeonardoTabId: updated.id, lastLeonardoUrl: targetUrl });
      return updated;
    }
    await chrome.storage.local.set({ lastLeonardoTabId: match.id, lastLeonardoUrl: match.url });
    return match;
  }
  const created = await chrome.tabs.create({ url: fallback });
  await chrome.storage.local.set({ lastLeonardoTabId: created.id, lastLeonardoUrl: created.url });
  return created;
}

// Helper: send a message to a tab, retrying briefly if the content script
// has not finished loading yet.
async function sendToTab(tabId, message, { retries = 8, delayMs = 500 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (err) {
      lastErr = err;
      // The content script may not be registered yet (e.g. fresh tab).
      // Inject it manually as a fallback before retrying.
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ["content.js"],
        });
      } catch (_inj) {
        // Ignore: page may still be navigating.
      }
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr || new Error("sendToTab: gave up after retries");
}

// Track downloaded file ids so we don't save the same image twice.
const DOWNLOADED_KEY = "downloadedFileIds";

async function downloadImage({ url, filename, fileId }) {
  if (!url) return { ok: false, error: "missing url" };
  if (fileId) {
    const seen = (await chrome.storage.local.get(DOWNLOADED_KEY))[DOWNLOADED_KEY] || {};
    if (seen[fileId]) {
      return { ok: true, skipped: true, reason: "duplicate" };
    }
    seen[fileId] = Date.now();
    await chrome.storage.local.set({ [DOWNLOADED_KEY]: seen });
  }
  try {
    const id = await chrome.downloads.download({
      url,
      filename: filename || undefined,
      conflictAction: "uniquify",
      saveAs: false,
    });
    return { ok: true, downloadId: id };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      switch (msg?.type) {
        case "ensureLeonardoTab": {
          const tab = await ensureLeonardoTab(msg.targetUrl);
          if (tab.id != null && msg.focus) {
            await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
            await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
          }
          sendResponse({ ok: true, tabId: tab.id, url: tab.url });
          return;
        }
        case "submitPrompt":
        case "detectReadiness":
        case "waitForCompletion":
        case "cancelJob": {
          const tab = await ensureLeonardoTab(msg.targetUrl);
          const result = await sendToTab(tab.id, msg);
          sendResponse(result);
          return;
        }
        case "downloadImage": {
          const result = await downloadImage(msg.payload || {});
          sendResponse(result);
          return;
        }
        case "clearDownloadCache": {
          await chrome.storage.local.remove(DOWNLOADED_KEY);
          sendResponse({ ok: true });
          return;
        }
        default:
          sendResponse({ ok: false, error: `unknown message type: ${msg?.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err?.message ?? err) });
    }
  })();
  return true; // async response
});
