// Pure helpers for parsing the prompt textarea into queue items and for
// rendering filename templates.

export function parsePrompts(raw, splitMode) {
  if (!raw) return [];
  if (splitMode === "blank") {
    return raw
      .split(/\n\s*\n/)
      .map((chunk) => chunk.trim())
      .filter(Boolean);
  }
  // Default: one prompt per non-empty line.
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function makeQueueItem(prompt, idx) {
  return {
    id: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 8)}`,
    prompt,
    status: "queued", // queued | running | done | failed | skipped
    attempts: 0,
    imageUrls: [],
    error: null,
    startedAt: null,
    finishedAt: null,
  };
}

export function renderFilename(template, ctx) {
  const safePrompt = (ctx.prompt || "")
    .replace(/[\\/:*?"<>|]/g, "")
    .replace(/\s+/g, "_")
    .slice(0, 80);
  const now = ctx.now || new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const ext = (ctx.ext || "jpg").replace(/^\./, "");
  return template
    .replaceAll("{date}", date)
    .replaceAll("{time}", time)
    .replaceAll("{prompt}", safePrompt || "prompt")
    .replaceAll("{idx}", String(ctx.idx ?? 0))
    .replaceAll("{fileId}", ctx.fileId || "")
    .replaceAll("{ext}", ext);
}

export function extFromUrl(url) {
  try {
    const u = new URL(url);
    const m = u.pathname.match(/\.([a-zA-Z0-9]+)$/);
    return m ? m[1].toLowerCase() : "jpg";
  } catch {
    return "jpg";
  }
}

export function fileIdFromUrl(url) {
  // Leonardo CDN URLs typically embed a UUID for each generated asset.
  // We use it as the de-duplication key.
  const m = String(url).match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  if (m) return m[1].toLowerCase();
  // Fallback: hash the URL path.
  try {
    const u = new URL(url);
    return u.pathname.replace(/[^a-zA-Z0-9]+/g, "").slice(-32);
  } catch {
    return String(url).replace(/[^a-zA-Z0-9]+/g, "").slice(-32);
  }
}
