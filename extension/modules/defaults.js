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

export const DEFAULT_FILENAME_TEMPLATE =
  "leonardo/{date}/{prompt}-{idx}.{ext}";

export const DEFAULT_SETTINGS = {
  promptSelector: "",
  generateSelector: "",
  imageSelector: "",
  filenameTemplate: DEFAULT_FILENAME_TEMPLATE,
  delaySeconds: 3,
  timeoutSeconds: 180,
  autoDownload: true,
  autoRetry: false,
  splitMode: "line",
};

export function effectiveSelector(custom, fallback) {
  return (custom && custom.trim()) ? custom.trim() : fallback;
}
