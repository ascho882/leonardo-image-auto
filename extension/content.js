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

  function detectReadiness(settings) {
    const promptEl = findFirstVisible(
      settings?.promptSelector?.trim() || DEFAULT_PROMPT_SELECTORS,
    );
    const generateEl = findFirstVisible(
      settings?.generateSelector?.trim() || DEFAULT_GENERATE_SELECTORS,
    );
    const onGenPage = /\/image-generation|\/generate|\/realtime/.test(location.pathname);
    const ready = Boolean(promptEl && generateEl);
    return {
      ok: true,
      ready,
      onGenPage,
      url: location.href,
      promptFound: Boolean(promptEl),
      generateFound: Boolean(generateEl),
    };
  }

  // ---------- SUBMIT + WAIT ------------------------------------------------

  function snapshotImageIds(selectorList) {
    const imgs = findAllMatching(selectorList);
    return new Set(imgs.map((img) => img.getAttribute("src") || img.dataset.src || ""));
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

  async function waitForCompletion({ baseline, timeoutMs, imageSelector }) {
    const baselineSet = new Set(baseline || []);
    const selectors = imageSelector?.trim() || DEFAULT_IMAGE_SELECTORS;

    // Phase 1: wait for at least one new image to appear.
    let newImages = [];
    await waitFor(
      () => {
        const current = findAllMatching(selectors);
        newImages = current.filter((img) => {
          const src = img.getAttribute("src") || img.dataset.src || "";
          return src && !baselineSet.has(src);
        });
        return newImages.length > 0;
      },
      { timeoutMs, intervalMs: 750 },
    );

    // Phase 2: wait for the new-image count to stabilize (no growth in 4s).
    let lastCount = newImages.length;
    let stableSince = Date.now();
    while (Date.now() - stableSince < 4000) {
      await new Promise((r) => setTimeout(r, 750));
      const current = findAllMatching(selectors);
      const fresh = current.filter((img) => {
        const src = img.getAttribute("src") || img.dataset.src || "";
        return src && !baselineSet.has(src);
      });
      if (fresh.length !== lastCount) {
        lastCount = fresh.length;
        stableSince = Date.now();
      }
      newImages = fresh;
    }

    const urls = newImages
      .map((img) => img.getAttribute("src") || img.dataset.src)
      .filter(Boolean);
    return { ok: true, imageUrls: Array.from(new Set(urls)) };
  }

  // ---------- MESSAGE ROUTER -----------------------------------------------

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    (async () => {
      try {
        switch (msg?.type) {
          case "detectReadiness":
            sendResponse(detectReadiness(msg.settings || {}));
            return;
          case "submitPrompt": {
            const baselineSet = snapshotImageIds(
              (msg.settings && msg.settings.imageSelector?.trim()) || DEFAULT_IMAGE_SELECTORS,
            );
            const baseline = Array.from(baselineSet);
            const submit = await submitPrompt(msg.prompt, msg.settings || {});
            sendResponse({ ...submit, baseline });
            return;
          }
          case "waitForCompletion": {
            try {
              const result = await waitForCompletion({
                baseline: msg.baseline || [],
                timeoutMs: (msg.timeoutSeconds || 180) * 1000,
                imageSelector:
                  (msg.settings && msg.settings.imageSelector) || DEFAULT_IMAGE_SELECTORS,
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
