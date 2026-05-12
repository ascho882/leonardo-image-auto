# Leonardo Image Auto

A small Chrome / Edge extension (Manifest V3) that turns
[Leonardo.ai](https://app.leonardo.ai/image-generation) into a hands-off batch
tool. Paste a list of prompts into the side panel, hit **Start**, and walk
away — the panel feeds each prompt to the image generator, waits for the
result to finish rendering, and downloads the images sequentially.

It uses your existing browser session — **no API key required**.

> Inspired by the workflow of the closed-source
> ["ChatGPT Image Auto"](https://chromewebstore.google.com/detail/chatgpt-image-auto/gedfnhdibkfgacmkbjgpfjihacalnlpn)
> extension by *duckmartians*. This project is a clean re-implementation
> targeting Leonardo.ai and shares no source code with that extension.

## Features

- **Side-panel queue.** Paste prompts line-by-line, import a `.txt` file, or
  switch to blank-line-separated mode for longer multi-line prompts.
- **Strict serial execution.** Prompts run one at a time. The extension waits
  for new images to appear and stabilize before moving on.
- **Auto-download with dedup.** Generated images are saved to your Downloads
  folder. A per-file ID cache prevents the same image from being saved twice.
- **Configurable selectors.** Leonardo is an SPA whose DOM changes
  frequently. The Settings tab lets you override the prompt, generate-button,
  and image selectors without reloading the extension.
- **Per-row retry & live log.** Each prompt shows its status (queued /
  running / done / failed). Failed prompts can be retried individually, and
  the panel keeps a scrollback log of submissions and downloads.
- **Library tab.** Keeps a local index of every image the extension has
  saved, with the original prompt attached for later reference.

## Install (unpacked)

1. Clone or download this repo.
2. Open **chrome://extensions** (or `edge://extensions`).
3. Toggle **Developer mode** on.
4. Click **Load unpacked** and pick the `extension/` directory from this
   repo.
5. Pin the extension to the toolbar, then click its icon to open the side
   panel.

## Usage

1. Sign in to [app.leonardo.ai](https://app.leonardo.ai/) in any tab. The
   first time you install, the extension opens the image-generation page
   automatically.
2. Open the side panel.
3. Paste your prompts (one per line), or import a `.txt` file.
4. Pick a model / aspect ratio / style on Leonardo's normal UI just like you
   would for a single generation. The extension does **not** override those
   settings — whatever is selected on the page is what each prompt will use.
5. (Optional) Tune **Delay between prompts** and **Per-prompt timeout** to
   match your generation speed and rate limits.
6. Click **Start**. Watch the queue tick through. Use **Pause** to
   temporarily halt before the next prompt, or **Stop** to abort.

### When detection fails

If the status card says *"UI not found"*, Leonardo has likely shipped a
DOM change. Open the **Settings** tab and override the affected selector.
Each field accepts a comma-separated list of CSS selectors; the first match
wins. The defaults the extension ships with are shown directly below each
field.

## Project layout

```
extension/
  manifest.json          MV3 manifest
  background.js          Service worker: side panel, tab routing, downloads
  content.js             Injected on app.leonardo.ai
  sidepanel.html/css/js  Side panel UI + queue controller
  modules/
    defaults.js          Default selectors and run-time config
    queue.js             Prompt parsing + filename templating
    storage.js           chrome.storage.local helpers
  _locales/en/messages.json
  images/                Toolbar icons
```

## Filename template

The Settings tab exposes a `filenameTemplate` field. Available tokens:

| Token        | Replaced with                                                  |
| ------------ | -------------------------------------------------------------- |
| `{date}`     | `YYYY-MM-DD`                                                   |
| `{time}`     | `HHMMSS`                                                       |
| `{prompt}`   | First 80 chars of the prompt (sanitized, spaces → underscores) |
| `{idx}`      | 1-based image index within the prompt                          |
| `{fileId}`   | UUID parsed out of the CDN URL, used for de-dup                |
| `{ext}`      | File extension parsed from the URL (defaults to `jpg`)         |

Default template: `leonardo/{date}/{prompt}-{idx}.{ext}`.

## Permissions

| Permission       | Why                                                              |
| ---------------- | ---------------------------------------------------------------- |
| `sidePanel`      | Required to open the queue UI as a Chrome side panel.            |
| `activeTab`      | Resolve the active Leonardo tab without listing every URL.       |
| `alarms`         | Reserved for future scheduled-run support.                       |
| `downloads`      | Save generated images to disk via `chrome.downloads.download`.   |
| `scripting`      | Re-inject the content script if a fresh Leonardo tab loads.      |
| `storage`        | Persist settings, queue history, and the dedup cache locally.    |
| `tabs`           | Find or focus the user's existing Leonardo tab.                  |
| `host: leonardo` | Send messages to and download from `app.leonardo.ai` and its CDN.|

The extension does **not** transmit prompts or images to any server other
than Leonardo's own. Everything stays in the browser.

## Status

Early scaffold — selectors are based on Leonardo's general DOM patterns but
have not been exhaustively tested. PRs welcome.

## License

[MIT](LICENSE).
