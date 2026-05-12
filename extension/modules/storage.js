// Tiny wrapper around chrome.storage.local that gives us promise-based
// reads/writes plus a typed change subscription for the side panel.

export async function readSettings(defaults) {
  const stored = await chrome.storage.local.get("settings");
  return { ...defaults, ...(stored.settings || {}) };
}

export async function writeSettings(settings) {
  await chrome.storage.local.set({ settings });
}

export async function readLibrary() {
  const stored = await chrome.storage.local.get("library");
  return Array.isArray(stored.library) ? stored.library : [];
}

export async function appendLibrary(entries) {
  const existing = await readLibrary();
  // Newest first; cap at 500 entries to keep storage bounded.
  const next = [...entries, ...existing].slice(0, 500);
  await chrome.storage.local.set({ library: next });
  return next;
}

export async function clearLibrary() {
  await chrome.storage.local.set({ library: [] });
}

export function onStorageChanged(key, callback) {
  const listener = (changes, area) => {
    if (area === "local" && changes[key]) {
      callback(changes[key].newValue);
    }
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}
