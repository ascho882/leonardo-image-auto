// Default Leonardo.ai selectors and run-time config.
// These are intentionally permissive: the content script will try each
// comma-separated selector in order and use the first one that matches.
// Users can override these from the Settings tab without reloading the
// extension. When Leonardo's UI changes, only the selectors need updating.

export const DEFAULT_PROMPT_SELECTORS = [
  // Most stable: textarea labeled by an aria-label that includes "prompt".
  'textarea[aria-label*="prompt" i]',
  'textarea[placeholder*="prompt" i]',
  'textarea[placeholder*="describe" i]',
  'textarea[data-testid*="prompt" i]',
  'textarea[name*="prompt" i]',
  'textarea#prompt',
  // Last resort: any visible textarea on the page.
  "textarea",
].join(", ");

export const DEFAULT_GENERATE_SELECTORS = [
  'button[data-testid*="generate" i]',
  'button[aria-label*="generate" i]',
  'button[type="submit"][aria-label*="generate" i]',
  // Fallback: any button that contains the literal text "Generate".
  // The content script does a text match for this case.
  'button[__text="Generate"]',
].join(", ");

export const DEFAULT_IMAGE_SELECTORS = [
  // Generated images on Leonardo typically come from cdn.leonardo.ai.
  'img[src*="cdn.leonardo.ai"]',
  'img[src*="leonardo-image-gen"]',
  'img[alt*="Generated" i]',
  '[data-testid*="generated"] img',
].join(", ");

export const DEFAULT_VIDEO_SELECTORS = [
  // Generated videos on Leonardo also live on cdn.leonardo.ai.
  // A <video> element may carry the URL directly on the element, on a
  // <source> child, or be referenced via a `poster` attribute. Cover all.
  'video[src*="cdn.leonardo.ai"]',
  'video source[src*="cdn.leonardo.ai"]',
  'video[src*="leonardo-video-gen"]',
  'video source[src*="leonardo-video-gen"]',
  '[data-testid*="video"] video',
].join(", ");

// Default landing URL for the Leonardo video generator. Includes the exact
// query parameters used by the LTX 9:16 1080p preset the user wants the
// Video tab to default to. Users can override this from Settings later.
export const DEFAULT_VIDEO_URL =
  "https://app.leonardo.ai/generate?model=ltxv-2.3-fast" +
  "&aspectRatio=9:16&mode=RESOLUTION_1080&quantity=1" +
  "&seedEnabled=false&negativePromptEnabled=false&promptEnhance=AUTO" +
  "&startFrame=%5B%7B%22id%22%3A%2210e2c78a-4181-4499-8c09-e8d1f3174f42%22%2C" +
  "%22type%22%3A%22UPLOADED%22%2C%22disabled%22%3Afalse%2C%22width%22%3A1536%2C" +
  "%22height%22%3A2752%7D%5D&duration=18";

export const DEFAULT_IMAGE_URL = "https://app.leonardo.ai/image-generation";

export const DEFAULT_FILENAME_TEMPLATE =
  "leonardo/{date}/{prompt}-{idx}.{ext}";

export const DEFAULT_SETTINGS = {
  promptSelector: "",
  generateSelector: "",
  imageSelector: "",
  videoSelector: "",
  videoUrl: "",
  filenameTemplate: DEFAULT_FILENAME_TEMPLATE,
  delaySeconds: 3,
  timeoutSeconds: 180,
  videoTimeoutSeconds: 600,
  autoDownload: true,
  autoRetry: false,
  splitMode: "line",
};

export function effectiveSelector(custom, fallback) {
  return (custom && custom.trim()) ? custom.trim() : fallback;
}
