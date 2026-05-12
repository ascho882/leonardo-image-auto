// Content script injected into https://app.leonardo.ai/*.
//
// Responsibilities:
//   - Locate Leonardo's prompt textarea and Generate button using either
//     user-supplied or built-in default CSS selectors.
//   - Fill the textarea, dispatch the React-friendly events Leonardo needs
//     to register the value, then click Generate.
//   - Snapshot existing generated <img> elements before submission so we
//     can detect new ones, and resolve when a fresh batch appears AND
//     stops growing (i.e. generation finished).
//   - Report results back to the side panel via runtime messages.
//
// The script is intentionally defensive: Leonardo is a SPA whose DOM and
// class names change frequently. Anything that depends on the exact DOM
// is wrapped in try/catch with timeouts and explicit error codes.

(() => {
  if (window.__leonardoImageAutoLoaded) return;
  window.__leonardoImageAutoLoaded = true;

  // ---------- DEFAULTS (kept in sync with modules/defaults.js) -------------

  const DEFAULT_PROMPT_SELECTORS =
    'textarea[aria-label*="prompt" i], textarea[placeholder*="prompt" i], ' +
    'textarea[placeholder*="describe" i], textarea[data-testid*="prompt" i], ' +
    'textarea[name*="prompt" i], textarea#prompt, textarea';

  const DEFAULT_GENERATE_SELECTORS =
    'button[data-testid*="generate" i], button[aria-label*="generate" i], ' +
    'button[type="submit"][aria-label*="generate" i], button[__text="Generate"]';

  const DEFAULT_IMAGE_SELECTORS =
    'img[src*="cdn.leonardo.ai"], img[src*="leonardo-image-gen"], ' +
    'img[alt*="Generated" i], [data-testid*="generated"] img';

  const DEFAULT_VIDEO_SELECTORS =
    'video[src*="cdn.leonardo.ai"], video source[src*="cdn.leonardo.ai"], ' +
    'video[src*="leonardo-video-gen"], video source[src*="leonardo-video-gen"], ' +
    '[data-testid*="video"] video';

  // ---------- DOM HELPERS --------------------------------------------------

  function isVisible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    const style = window.getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
  }

  function findFirstVisible(selectorList) {
    const list = (selectorList || "").split(",").map((s) => s.trim()).filter(Boolean);
    for (const sel of list) {
      // Pseudo-selector: button[__text="Generate"] => button whose textContent matches.
      const textMatch = sel.match(/^([a-zA-Z]+)\[__text="(.+)"\]$/);
      if (textMatch) {
        const tag = textMatch[1];
        const text = textMatch[2].toLowerCase();
        const candidates = document.querySelectorAll(tag);
        for (const c of candidates) {
          if (c.textContent && c.textContent.trim().toLowerCase() === text && isVisible(c)) {
            return c;
          }
        }
        continue;
      }
      try {
        const matches = document.querySelectorAll(sel);
        for (const m of matches) {
          if (isVisible(m)) return m;
        }
        if (matches[0]) return matches[0]; // accept hidden as last resort
      } catch (_err) {
        // invalid selector, ignore
      }
    }
    return null;
  }

  function findAllMatching(selectorList) {
    const list = (selectorList || "").split(",").map((s) => s.trim()).filter(Boolean);
    const seen = new Set();
    const out = [];
    for (const sel of list) {
      try {
        for (const el of document.querySelectorAll(sel)) {
          if (!seen.has(el)) {
            seen.add(el);
            out.push(el);
          }
        }
      } catch (_err) {
        // invalid selector, ignore
      }
    }
    return out;
  }

  // Read the source URL off either an <img>, a <video>, or a <source> child
  // of a <video>. <video> sometimes lazy-loads the src so we also check the
  // currentSrc / dataset.src fallback.
  function readSrc(el) {
    if (!el) return "";
    if (el.tagName === "SOURCE") return el.getAttribute("src") || el.src || "";
    if (el.tagName === "VIDEO") {
      const explicit = el.getAttribute("src");
      if (explicit) return explicit;
      const child = el.querySelector("source[src]");
      if (child) return child.getAttribute("src") || "";
      return el.currentSrc || el.dataset?.src || "";
    }
    return el.getAttribute("src") || el.dataset?.src || "";
  }

  function selectorsForMode(settings, mode) {
    if (mode === "video") {
      return settings?.videoSelector?.trim() || DEFAULT_VIDEO_SELECTORS;
    }
    return settings?.imageSelector?.trim() || DEFAULT_IMAGE_SELECTORS;
  }

  // React swallows native value setters; we have to use the native one and
  // dispatch an `input` event for controlled textareas to update.
  function setNativeValue(el, value) {
    const proto = Object.getPrototypeOf(el);
    const desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && desc.set) {
      desc.set.call(el, value);
    } else {
      el.value = value;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function waitFor(predicate, { timeoutMs = 30000, intervalMs = 250 } = {}) {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        let result;
        try {
          result = predicate();
        } catch (err) {
          return reject(err);
        }
        if (result) return resolve(result);
        if (Date.now() - started > timeoutMs) return reject(new Error("timeout"));
        setTimeout(tick, intervalMs);
      };
      tick();
    });
  }

  // ---------- DETECTION ----------------------------------------------------

  // Identify what page we're on so the side panel can present mode-aware
  // status messages. Image gen lives at /image-generation; the new video
  // generator is the /generate route, often with a model= query param.
  function classifyPage() {
    const path = location.pathname;
    if (/\/image-generation/.test(path)) return "image";
    if (/\/generate|\/realtime/.test(path)) return "video";
    return "other";
  }

  function detectReadiness(settings, mode) {
    const promptEl = findFirstVisible(
      settings?.promptSelector?.trim() || DEFAULT_PROMPT_SELECTORS,
    );
    const generateEl = findFirstVisible(
      settings?.generateSelector?.trim() || DEFAULT_GENERATE_SELECTORS,
    );
    const pageKind = classifyPage();
    // If mode is given, require it to match the page; otherwise accept any
    // of the known generator routes.
    const onGenPage = mode
      ? pageKind === mode
      : pageKind !== "other";
    const ready = Boolean(promptEl && generateEl);
    return {
      ok: true,
      ready,
      onGenPage,
      pageKind,
      url: location.href,
      promptFound: Boolean(promptEl),
      generateFound: Boolean(generateEl),
    };
  }

  // ---------- SUBMIT + WAIT ------------------------------------------------

  function snapshotResultSrcs(selectorList) {
    const els = findAllMatching(selectorList);
    return new Set(els.map((el) => readSrc(el)).filter(Boolean));
  }

  async function submitPrompt(prompt, settings) {
    const promptEl = findFirstVisible(
      settings?.promptSelector?.trim() || DEFAULT_PROMPT_SELECTORS,
    );
    if (!promptEl) {
      return { ok: false, error: "Prompt textarea not found." };
    }
    const generateEl = findFirstVisible(
      settings?.generateSelector?.trim() || DEFAULT_GENERATE_SELECTORS,
    );
    if (!generateEl) {
      return { ok: false, error: "Generate button not found." };
    }

    promptEl.focus();
    setNativeValue(promptEl, prompt);
    // Allow React to process state changes before clicking.
    await new Promise((r) => setTimeout(r, 250));

    if (generateEl.disabled) {
      // Some Leonardo flows disable the button until the textarea blurs.
      promptEl.blur();
      await new Promise((r) => setTimeout(r, 250));
    }
    if (generateEl.disabled) {
      return { ok: false, error: "Generate button is disabled. Are you out of tokens or signed out?" };
    }

    generateEl.click();
    return { ok: true };
  }

  async function waitForCompletion({ baseline, timeoutMs, resultSelector }) {
    const baselineSet = new Set(baseline || []);
    const selectors = resultSelector;

    // Phase 1: wait for at least one new result element to appear.
    let newEls = [];
    await waitFor(
      () => {
        const current = findAllMatching(selectors);
        newEls = current.filter((el) => {
          const src = readSrc(el);
          return src && !baselineSet.has(src);
        });
        return newEls.length > 0;
      },
      { timeoutMs, intervalMs: 750 },
    );

    // Phase 2: wait for the new-result count to stabilize (no growth in 4s).
    let lastCount = newEls.length;
    let stableSince = Date.now();
    while (Date.now() - stableSince < 4000) {
      await new Promise((r) => setTimeout(r, 750));
      const current = findAllMatching(selectors);
      const fresh = current.filter((el) => {
        const src = readSrc(el);
        return src && !baselineSet.has(src);
      });
      if (fresh.length !== lastCount) {
        lastCount = fresh.length;
        stableSince = Date.now();
      }
      newEls = fresh;
    }

    const urls = newEls.map((el) => readSrc(el)).filter(Boolean);
    return { ok: true, imageUrls: Array.from(new Set(urls)) };
  }

  // ---------- MESSAGE ROUTER -----------------------------------------------

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    (async () => {
      try {
        switch (msg?.type) {
          case "detectReadiness":
            sendResponse(detectReadiness(msg.settings || {}, msg.mode));
            return;
          case "submitPrompt": {
            const resultSelector = selectorsForMode(msg.settings || {}, msg.mode);
            const baselineSet = snapshotResultSrcs(resultSelector);
            const baseline = Array.from(baselineSet);
            const submit = await submitPrompt(msg.prompt, msg.settings || {});
            sendResponse({ ...submit, baseline });
            return;
          }
          case "waitForCompletion": {
            try {
              const resultSelector = selectorsForMode(msg.settings || {}, msg.mode);
              const result = await waitForCompletion({
                baseline: msg.baseline || [],
                timeoutMs: (msg.timeoutSeconds || 180) * 1000,
                resultSelector,
              });
              sendResponse(result);
            } catch (err) {
              sendResponse({ ok: false, error: String(err?.message ?? err) });
            }
            return;
          }
          case "cancelJob":
            // No-op: Leonardo doesn't expose a generic "cancel current generation"
            // button reliably. The side panel just stops issuing new prompts.
            sendResponse({ ok: true });
            return;
          default:
            sendResponse({ ok: false, error: `unknown content message: ${msg?.type}` });
        }
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message ?? err) });
      }
    })();
    return true;
  });
})();
