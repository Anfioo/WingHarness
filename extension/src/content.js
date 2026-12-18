// Adapted from moin (MIT), https://github.com/exxvius/moin — see PRIVACY.md.
//
// The browser must resolve the link before handing a download to WingHarness.
// A URL that looks like a file can still redirect to a landing page or an auth
// flow, so this script intentionally never intercepts link clicks. The
// background listens for the browser's actual download and uses its final URL.
//
// Loaded after i18n.js in the manifest's content_scripts, so `t`,
// `applyI18n` and `shortenFileName` are already defined here.

(() => {
  const B = globalThis.browser ?? globalThis.chrome;

  // ---- In-page "start WingHarness" prompt -------------------------------
  // The background asks us to show this when WingHarness is down, so the prompt
  // appears over the page instead of in a separate popup window. The extension
  // can't launch the app, so the primary action is "I started it, try again".
  B.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== "wingharness-show-prompt") return;
    showRetryPrompt(msg.file).then((retry) => sendResponse({ retry }));
    return true; // keep the channel open for the async answer
  });

  function showRetryPrompt(file) {
    return new Promise((resolve) => {
      // A shadow root keeps the page's CSS from bleeding into (or breaking) the
      // prompt, and vice versa. The prompt itself is a native modal dialog in
      // the top layer, so the page behind it keeps its own focus/inert state.
      const previousFocus =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const host = document.createElement("div");
      host.style.cssText = "all:initial;";
      host.setAttribute("lang", B.i18n.getUILanguage());
      const shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML = PROMPT_MARKUP;
      applyI18n(shadow);
      shadow.querySelector(".mark").src = B.runtime.getURL("icons/icon.svg");
      const fullName = file || t("promptFallbackFile");
      shadow.querySelector(".file-name").textContent = shortenFileName(fullName, 44);
      shadow.querySelector(".file-full").textContent = fullName;

      const dialog = shadow.querySelector("dialog");
      let settled = false;
      const done = (retry) => {
        if (settled) return;
        settled = true;
        if (dialog.open) dialog.close();
        host.remove();
        if (previousFocus && previousFocus.isConnected) {
          try {
            previousFocus.focus({ preventScroll: true });
          } catch {
            previousFocus.focus();
          }
        }
        resolve(retry);
      };

      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        done(false);
      });
      dialog.addEventListener("click", (event) => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        const outside =
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom;
        if (outside) done(false);
      });
      shadow.querySelector("#wh-retry").addEventListener("click", () => done(true));
      shadow.querySelector("#wh-cancel").addEventListener("click", () => done(false));

      (document.body || document.documentElement).appendChild(host);
      dialog.showModal();
    });
  }

  // Palette and type mirror src/theme.css (the desktop app's neutral shadcn
  // tokens), so the prompt belongs to WingHarness on any page and in either
  // color scheme.
  const PROMPT_MARKUP = `
    <style>
      :host {
        --wh-card: oklch(1 0 0);
        --wh-text: oklch(0.145 0 0);
        --wh-muted: oklch(0.556 0 0);
        --wh-border: oklch(0.922 0 0);
        --wh-ghost: oklch(0.97 0 0);
        --wh-primary: oklch(0.205 0 0);
        --wh-primary-text: oklch(0.985 0 0);
      }
      @media (prefers-color-scheme: dark) {
        :host {
          --wh-card: oklch(0.19 0 0);
          --wh-text: oklch(0.985 0 0);
          --wh-muted: oklch(0.708 0 0);
          --wh-border: oklch(0.269 0 0);
          --wh-ghost: oklch(0.269 0 0);
          --wh-primary: oklch(0.985 0 0);
          --wh-primary-text: oklch(0.205 0 0);
        }
      }
      *, *::before, *::after { box-sizing: border-box; }
      .card {
        position: fixed; inset: 0; margin: auto;
        width: 380px; max-width: calc(100vw - 32px);
        max-height: calc(100dvh - 32px);
        overflow: hidden;
        background: var(--wh-card); color: var(--wh-text);
        border: 1px solid var(--wh-border); border-radius: 10px;
        padding: 22px 22px 18px; box-shadow: 0 18px 50px rgb(0 0 0 / 0.4);
        font:
          14px/1.55 Inter, ui-sans-serif, system-ui, -apple-system,
          "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
        -webkit-font-smoothing: antialiased;
      }
      .card[open] { display: flex; flex-direction: column; }
      .card::backdrop { background: rgb(0 0 0 / 0.45); }
      .row { display: flex; flex: none; align-items: center; gap: 12px; margin-bottom: 12px; }
      .mark { width: 34px; height: 34px; flex: none; border-radius: 8px; }
      h1 { margin: 0; font-size: 16px; font-weight: 600; }
      .body { min-height: 0; overflow-y: auto; }
      p { margin: 0 0 6px; color: var(--wh-muted); }
      .file-details {
        margin: 4px 0 16px; padding: 8px 12px; background: var(--wh-ghost);
        border-radius: 8px; font-size: 13px;
      }
      .file-details summary { cursor: pointer; }
      .file-name { word-break: break-word; overflow-wrap: anywhere; }
      .file-toggle { margin-left: 8px; color: var(--wh-muted); font-size: 12px; }
      .file-collapse { display: none; }
      .file-details[open] .file-expand { display: none; }
      .file-details[open] .file-collapse { display: inline; }
      .file-full {
        margin: 6px 0 0; padding-top: 6px; border-top: 1px solid var(--wh-border);
        color: var(--wh-text); font-size: 13px;
        word-break: break-all; overflow-wrap: anywhere; white-space: pre-wrap;
      }
      .actions { display: flex; flex: none; flex-wrap: wrap; gap: 10px; justify-content: flex-end; }
      button {
        min-height: 36px; padding: 0 14px; border-radius: 8px;
        border: 1px solid var(--wh-border); background: transparent;
        color: var(--wh-text); font: inherit; font-weight: 500; cursor: pointer;
      }
      button:hover { background: var(--wh-ghost); }
      button.primary {
        background: var(--wh-primary); border-color: var(--wh-primary);
        color: var(--wh-primary-text);
      }
      button.primary:hover { opacity: 0.9; }
      button:focus-visible { outline: 2px solid var(--wh-text); outline-offset: 2px; }
      @media (prefers-reduced-motion: reduce) {
        * { transition: none !important; }
      }
      @media (forced-colors: active) {
        button:focus-visible { outline: 2px solid Highlight; }
      }
      @media (max-width: 360px) {
        .card { padding: 18px 16px 14px; }
      }
    </style>
    <dialog class="card" aria-labelledby="wh-title" aria-describedby="wh-body wh-file">
      <div class="row">
        <img class="mark" alt="" />
        <h1 id="wh-title" data-i18n="promptTitle">WingHarness isn't running</h1>
      </div>
      <div class="body">
        <p id="wh-body" data-i18n="promptBody">Start WingHarness, then send it this download.</p>
        <details class="file-details" id="wh-file">
          <summary>
            <span class="file-name"></span>
            <span class="file-toggle">
              <span class="file-expand" data-i18n="promptShowFullName">Show full name</span>
              <span class="file-collapse" data-i18n="promptHideFullName">Hide full name</span>
            </span>
          </summary>
          <p class="file-full"></p>
        </details>
      </div>
      <div class="actions">
        <button id="wh-cancel" type="button" data-i18n="promptNotNow" autofocus>Not now</button>
        <button id="wh-retry" type="button" class="primary" data-i18n="promptRetry">I started it</button>
      </div>
    </dialog>`;
})();
