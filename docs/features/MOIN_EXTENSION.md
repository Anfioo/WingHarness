# Browser download capture

**WingHarness — download capture** is the companion browser extension for the
Downloads page. It sends HTTP/HTTPS links, the browser-selected filename and the
request context to WingHarness over `127.0.0.1`. The source lives in
`extension/`; it is plain JavaScript, has no runtime dependencies and is not
included in the desktop installer.

## Capture paths and behaviour

The extension hands off downloads only after the browser resolves the request:

1. **Automatic capture.** When enabled, the browser starts the download and
   follows its redirects. The extension waits for `DownloadItem.finalUrl` and
   the first response bytes before pausing the browser copy. It sends the
   browser's original download-request URL, allowing WingHarness to follow the
   redirect chain itself instead of reusing a browser-issued CDN signature.
2. **Context-menu capture.** Choosing **Download with WingHarness** starts the
   browser request under extension tracking, then hands the resolved download to
   WingHarness. The browser copy resumes if capture fails.
3. **Response interception, Firefox only.** The Firefox MV3 build can cancel a
   `Content-Disposition: attachment` response before its save dialog and forward
   the final response URL.

Every path can include the target URL's cookies, the referer and user-agent.
Automatic capture is off by default; enable it in the extension popup or options
page for ordinary link clicks. Chromium may show its save dialog before the extension
receives the resolved download; disable **Ask where to save each file before
downloading** to suppress it. `blob:`, `data:`, streaming-media and non-HTTP URLs
stay in the browser because WingHarness cannot fetch them as plain HTTP resources.

WingHarness must already be running. There is no custom URL scheme or deep link
to launch it. When the app is unreachable, the prompt can wait while you start
it manually; declining the prompt leaves the download to the browser.

## Install from Settings (Windows)

In Settings → Downloads → Browser extensions, choose Cloudflare or GitHub and check for a release. Opening Settings only reads the cache and scans the registry, common paths and Scoop. You can pick a supported portable browser executable for the current session.

- **Edge**: open Microsoft Edge Add-ons, select Get and confirm. No Chrome Web Store account is needed.
- **Other Chromium browsers**: the Chrome Web Store listing requires its own ID in the release manifest.
- **Firefox**: download the signed XPI first, then install and confirm in the browser. Downloads are checked against the SHA-256, extension ID and version; Firefox verifies the signature. Start installation again after downloading an update. Removing the cached file does not uninstall the extension.

`<data dir>/runtime/browser-extension/` holds the release metadata and Firefox package for offline Firefox installation. Missing store IDs or signed packages disable the corresponding actions. Older releases lack `extensions.json`. See the [release setup](../../extension/README.md). The manual loading steps below are for development.

Pairing still applies. Installing from Settings opens a 10-minute pairing
window for that browser family and shows its remaining time in the Settings
window; the extension exchanges it for the access token as soon as it loads.
The countdown ends as soon as the exchange succeeds or the extension makes an
authenticated request — a successful connection test is enough. An ordinary
store install has no window and must be paired manually by copying the token from
Settings → Downloads → Browser integration. The last authenticated request
includes connection tests and download submissions since startup, not proof of
installation or a live connection in any particular browser.

## Pairing

1. Start WingHarness, open **Settings → Downloads → Browser integration** and
   enable browser integration (default port `47653`). The app generates and
   stores the access token; the extension never invents one. Changing the switch
   or port takes effect after an app restart.
2. Start the extension installation from **Settings → Downloads → Browser
   extensions** and finish it in the browser within 10 minutes. The Settings
   window shows the window's remaining time; when the extension loads,
   `POST /pair` with its extension `Origin` receives the app's current token and
   port once and saves them, and the countdown ends as paired. A successful
   **Test connection** in the extension also ends the countdown as paired. No
   dialog or polling is involved. Chromium origins must also match the published
   Chrome or Edge store id; Firefox origins cannot be pinned to a store id, so
   the 10-minute window is the only proof of a Settings-initiated install there.
3. An ordinary store install, an expired window, or an unpaired update gets
   `403`. Paste the access token and enter the same port in the popup or options
   page, then click **Test connection**; **Open settings** opens the full options
   page.
4. Regenerating the token takes effect immediately and invalidates the old one.
   The extension does not re-pair automatically: a `401` on capture tells you to
   paste the current token in the popup or options.

## Interface, language and About

The toolbar popup shows the connection status, quick pairing fields and the
capture toggles; its **Open settings** button opens the options page, which
reuses the desktop app's neutral palette, radius tokens and system font stack
(`extension/src/theme.css` mirrors `src/index.css`). The options page's
**About** card links to the WingHarness repository and the upstream moin
repository, states both licenses (AGPL-3.0-only and MIT), and shows the two
marks: the WingHarness logo and the original moin icon.

Every extension surface follows the browser's own UI language through the
standard `_locales/` mechanism: English is the default locale and Simplified
Chinese (`zh_CN`) is bundled. The manifest name and description, the popup, the
options page, the in-page prompt, the fallback prompt window, the context menu
and the notifications all read the same message files. There is no separate
language setting.

Chromium does not accept SVG manifest icons, so `icons/icon.svg` ships with
16/32/48/128 PNG renders; Firefox loads the SVG directly.

## Load in Chrome, Edge or Brave

1. Open `chrome://extensions`, `edge://extensions` or `brave://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select the repository's `extension/` folder.
   Its `manifest.json` is the Chromium MV3 manifest with a service worker.

No compile step is required for this path.

## Load in Firefox

Firefox uses background scripts instead of the Chromium service worker. From the
repository root run `pnpm build:extension`, or from `extension/` run
`node build.mjs`:

```bash
pnpm build:extension
```

Then open `about:debugging#/runtime/this-firefox`, choose **Load Temporary
Add-on…** and select `dist/firefox/manifest.json`. Grant host access if Firefox
asks for it. Temporary add-ons are removed when Firefox restarts and must be
loaded again.

The same command also creates `dist/chrome` and versioned Chrome/Firefox zip
files. It only packages the extension and does not participate in the app's
`pnpm build`. The release workflow runs it for every `v*` tag and attaches both
zips to the GitHub release.

## Permissions

| Permission                          | Why it is needed                                                                 |
| ----------------------------------- | -------------------------------------------------------------------------------- |
| `downloads`                         | Detect and pause browser downloads for fallback capture.                         |
| `contextMenus`                      | Add **Download with WingHarness** to supported page elements.                    |
| `cookies` and host access           | Read cookies only for the submitted download URL and contact `127.0.0.1`.        |
| `notifications`                     | Show success and error feedback.                                                 |
| `tabs`                              | Read the source page URL and display the app-start prompt.                       |
| `storage`                           | Save the port, token and capture preferences in browser-local extension storage. |
| `webRequest` / `webRequestBlocking` | Firefox only: intercept a server-driven attachment before its save dialog.       |

The extension runs only bundled code and does not download or execute remote
code.

## Privacy and local data

The extension has no analytics, tracking, remote service or developer endpoint.
The submitted URL, filename, cookies, referer and user-agent go only to
`http://127.0.0.1:<port>` on the user's machine. They are not sent to a third
party by the extension.

The token and capture preferences stay in the browser's extension storage.
After submission, WingHarness can persist the request headers in
`<data dir>/moin/downloads.db` and stores its own RPC token in
`<data dir>/moin/settings.json`. Protect both locations as sensitive data; see
[MOIN.md](./MOIN.md#data-layout-and-sensitive-data).

## RPC contract

- `GET /ping` requires no token and returns
  `{ "app": "wingharness", "version": "…" }`.
- `POST /add` requires `Authorization: Bearer <token>` and a JSON body such as
  `{ "url": "https://…", "headers": { "Cookie": "…", "Referer": "…", "User-Agent": "…" }, "filename": "…" }`.
  Success returns the created task. Failure returns a non-2xx response with
  `{ "error": "…" }`.
- `POST /pair` requires no token, only a valid browser-extension `Origin`
  (`chrome-extension://…` or `moz-extension://…`) and an active 10-minute
  installation window recorded when the user launched the install from Settings.
  On success it returns `200 { "token": "…", "port": 47653 }` once and consumes
  the window. Chromium origins must additionally match the cached published
  store id. A successful exchange, or any authenticated `/add` request such as
  the connection test, marks the installation window paired and ends the
  countdown in Settings. A non-extension origin or an install without a fresh
  window gets `403`; an empty configured token gets `503`. `/pair` never returns
  wildcard CORS headers; only valid extension origins are allowed.

The connection test deliberately posts `{}` to `/add`: `401` means the token is
wrong, while `400` for the missing URL proves that the app is reachable and the
token is accepted.

## Troubleshooting

| Symptom                                   | Action                                                                                                                                                                                                                     |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WingHarness is unreachable                | Start the app, enable browser integration and make the ports match. Restart after changing the app's switch or port.                                                                                                       |
| The test returns 401                      | Copy the current token from the app and paste it into the extension. No app restart is needed for a token change.                                                                                                          |
| Pairing returns 403                       | The extension was not installed from Settings, or the 10-minute window expired. Paste the token from Settings → Downloads → Browser integration, or reinstall from Settings.                                               |
| The port is occupied                      | Choose another port in the app, restart it, then use the same port in the extension. A bind failure does not crash WingHarness.                                                                                            |
| Chromium still opens a save dialog        | Enable auto-capture. Chromium exposes the download after redirect resolution, so the dialog may appear first; disable **Ask where to save each file before downloading** to suppress it.                                   |
| WingHarness receives HTML instead of file | Reload the extension so the updated version is active. Enable auto-capture; the extension no longer intercepts links by filename and now submits the browser's original download-request URL after a real response starts. |
| Right-click does nothing                  | Check the extension's capture switch and use an HTTP/HTTPS link. The menu lets the browser resolve redirects before capture; browser-internal, `blob:` and `data:` URLs are unsupported.                                   |
| Nothing appears in Downloads              | Check the app's task list, then inspect the extension background console. Chromium exposes **Inspect views: service worker**; Firefox exposes **Inspect** under `about:debugging`. Extension logs use `[wingharness]`.     |
| Firefox loses the extension after restart | This is expected for a temporary add-on. Load `dist/firefox/manifest.json` again.                                                                                                                                          |

## Source layout

```
extension/
  manifest.json            Chrome/Edge/Brave MV3, service worker
  manifest.firefox.json    Firefox MV3, background scripts
  build.mjs                Build dist/chrome and dist/firefox, then zip them
  _locales/                en and zh_CN message files (manifest and all UI)
  icons/                   WingHarness logo (SVG + 16/32/48/128 PNG) and moin.svg
  src/
    i18n.js                Locale lookup and data-i18n application
    theme.css              Palette and primitives shared with the app
    shared.js              Options, RPC client and cookie header
    content.js             Click interception and in-page app-start prompt
    background.js          Menus, capture paths, notifications and retry prompt
    prompt.html/.css/.js   Popup prompt for restricted pages
    popup.html/.css/.js    Toolbar popup: status, pairing and capture toggles
    options.html/.css/.js  Full options page: pairing, capture preferences and About
```

## Credits

Adapted from [moin](https://github.com/exxvius/moin) 0.4.0 at commit `79e7587`
(MIT). The `/ping` and `/add` contract remains compatible. WingHarness changes
the branding, uses its own logo for the extension while keeping moin's original
icon in About, keeps browser integration on port `47653`, and replaces automatic
`moin://` launching with an explicit start-app prompt.
