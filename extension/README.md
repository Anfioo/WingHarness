# WingHarness — browser download capture

A companion extension that hands your browser's downloads to [WingHarness](../).
It waits for the browser to resolve a real download, then lets WingHarness replay
the original request URL and follow its own redirects:

- **Browser download capture** — the browser follows redirects and creates its
  download entry. The extension waits for the final URL and the first file bytes,
  then pauses the browser copy and submits the original download-request URL to
  WingHarness. The app can obtain its own CDN redirect instead of reusing a
  browser-issued signed URL.
- **Response interception, Firefox only** — Firefox can cancel a
  `Content-Disposition: attachment` response before the browser's save dialog and
  hand its final response URL to WingHarness.

On Chrome, the browser may show its save dialog before the extension sees the
resolved download. Disable Chrome's **Ask where to save each file before
downloading** setting if you do not want that dialog. A **Download with
WingHarness** context-menu action also starts a browser request first, then passes
the request's original URL to WingHarness after the browser confirms that it is a download.

All paths include cookies, referer, and user-agent, so logged-in / gated
downloads work. You can also always right-click a link/image/video →
**Download with WingHarness**.

**Auto-capture is off by default.** Out of the box the extension only acts when
you explicitly choose **Download with WingHarness** from the context menu. When
you enable auto-capture in the extension's popup or options page, ordinary
browser downloads are handed over after the browser resolves their final URL.

If WingHarness isn't running when you capture something, the extension says so and
asks you to start it. **It cannot start the app for you** — there is no custom URL
scheme and no deep link — so the prompt offers to wait: start WingHarness from your
Start menu / launcher, click **I started it**, and the download is queued. Decline
and the browser downloads it normally.

## Options, language and About

Clicking the toolbar icon opens the extension's popup. It shows whether
WingHarness is reachable, pairs automatically when no token is stored (with a
**Pair again** button and pairing status), lets you paste the port and access
token inline as a fallback, and has the capture toggles. The options page — via
the popup's **Open settings** button or the browser's extension menu — repeats
the pairing and toggles with longer explanations and carries an **About** card
with the WingHarness repository, the upstream [moin](https://github.com/exxvius/moin)
project, both licenses and the original moin icon.

The interface follows the browser's own UI language. English and Simplified
Chinese are bundled in `_locales/`; the manifest name and description are
localized there too. There is no in-extension language switch — change the
browser's language to change the extension's.

The extension's visuals reuse the desktop app's neutral palette, radius tokens
and inter/system font stack (`src/theme.css` mirrors the app's `src/index.css`). The
WingHarness logo is `icons/icon.svg`, with 16/32/48/128 PNG renders for Chromium
(which does not accept SVG icons); Firefox loads the SVG directly.

## Setup

1. **Start WingHarness.** In **Settings → Downloads → Browser integration**, turn it
   on and note the port (default `47653`). The app generates and stores the access
   token; the extension never invents one. Changing the switch or port takes
   effect after restarting the app.
2. Load the extension (below).
3. On install (and on browser startup when no token is stored), the extension
   asks WingHarness to pair. Confirm the **Allow** dialog in the app — within 90
   seconds the extension saves the token and port automatically and notifies you
   that it is paired. If the app wasn't running, open the extension's popup and
   click **Pair again**; the status card shows the pairing state.
4. Manual fallback: open the extension's popup or options page, paste the access
   token from the app, set the port if you changed it, and click **Test
   connection** — it should say "Connected to WingHarness ✓".

Port and token must match on both sides. A regenerated token takes effect
immediately and invalidates the old one; the extension does not re-pair
automatically — a `401` on capture prompts you to open the popup and click
**Pair again**, or paste the new token in the options.

## Load it (development)

The extension is plain JavaScript — there is no compile step. Load the `extension/`
folder itself.

### Chrome / Edge / Brave

1. Go to `chrome://extensions` (or `edge://extensions`, `brave://extensions`).
2. Turn on **Developer mode**.
3. **Load unpacked** → select this `extension/` folder.

### Firefox

Firefox needs its own manifest (background scripts instead of a service worker), so
build the per-browser folders first. From the repository root:

```
pnpm build:extension
```

or from this folder:

```
node build.mjs
```

Then in `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → pick
`dist/firefox/manifest.json`.

> Firefox may ask you to grant host access the first time it reads cookies or
> reaches WingHarness — allow it. Temporary add-ons are removed when Firefox
> restarts, so re-load it after a restart.

`pnpm build:extension` (or `node build.mjs`) also writes zips to `dist/`
(`wingharness-chrome-<version>.zip`, `wingharness-firefox-<version>.zip`) for
handing a build to someone else. That is all the build does — it never touches the
app's `pnpm build`. The release workflow packages the Chrome, Edge and Firefox ZIPs and attaches
them to the GitHub release for each `v*` tag, so a published build can be
downloaded without running anything.

## Release configuration

In **GitHub → Settings → Secrets and variables → Actions**, optionally configure:

- **Variable** `EDGE_ADDONS_ID`: the 32-letter extension ID from the Microsoft
  Edge Add-ons listing URL, not the Partner Center product ID.
- **Variables** `EDGE_AUTO_PUBLISH=true` and `EDGE_PRODUCT_ID` plus **Secrets**
  `EDGE_CLIENT_ID` and `EDGE_API_KEY` enable [Edge updates](https://learn.microsoft.com/microsoft-edge/extensions-chromium/publish/api/using-addons-api)
  after initial manual listing. Without these settings the ZIP is still available.

  Both automatic and manual submissions check the version inside the Edge ZIP.
  The initial manual submission (0.1.1) is recorded in `edge_version.py`. After
  Microsoft accepts a new submission, a separate job records a lightweight tag
  `edge-submitted/<product>/<version>/<payload-sha256>` on the workflow commit.
  These tags do not start `v*` releases. Equal or older versions skip submission;
  changed files under the same version require a version bump. ZIP timestamps
  and compression are ignored. An accepted submission is not store approval.
  Microsoft responses indicating review in progress or no changes skip without
  recording a new version. Retry after review if a newer version was waiting.
  Submissions made outside CI are not automatically added to this history.
  For a rejected submission, correct the package and increment its version.
- **Variable** `CHROME_WEB_STORE_ID`: the 32-letter extension ID (`a`–`p`), not
  the store URL. Leave it unset for `storeId: null`. This does not upload to the store.
- **Secrets** `AMO_JWT_ISSUER` and `AMO_JWT_SECRET`: the JWT issuer and secret
  from [Mozilla's API credentials page](https://addons.mozilla.org/developers/addon/api/key/).
  Use the account that owns the Firefox add-on ID in `manifest.firefox.json`.
  The `extension-firefox-sign.yml` workflow passes them only to `web-ext sign
  --channel=unlisted`; signing does not publish a public AMO listing.

Bump each browser manifest's version when its packaged contents change, including
shared files. After `publish-extension` uploads all three ZIPs, the desktop matrix,
Firefox signing and Edge submission run in parallel. Edge downloads the ZIP from the same Actions run without draft access;
a standalone Edge run rebuilds it from the specified tag. Firefox uses the draft ZIP. Firefox reuses a matching signed version from this draft, a published release or an earlier draft, in that order.
The signed payload must match the current ZIP. If AMO already has that exact version
but no XPI is available, the job warns and leaves the release ZIP-only. Attach the
signed XPI under its expected name and rerun signing to verify and refresh the manifest. Missing credentials skip new signing. Only `extension-manifest.yml`
writes `extensions.json`, after both browser jobs finish, independently of the desktop
matrix. A failed store job remains visible; the manifest can still describe valid
attachments. Store IDs describe existing listings, not approval of an update.

Use **Run workflow** with an existing draft tag for each browser or to refresh the
manifest alone. Firefox refreshes the manifest by default on standalone runs. For
Edge, leave `product_id` blank for ZIP only, or enter the Partner Center product ID
to submit an update. Review the draft and manifest before publishing; R2 mirrors
published releases, not drafts.

`extensions.json` contains the app tag (`release`), `edgeStoreId`, `storeId`, the ZIPs
(`chrome`, `edge`, `firefoxZip`) and the signed XPI if available (`firefox`). Each non-null package
has its own `version`, `filename` and lowercase hex `sha256`. The R2 sync copies
this file unchanged to `WingHarness/<tag>/extensions.json` and, only for the
newest release, `WingHarness/latest/extensions.json`. Resolve package names
under `WingHarness/<release>/`, **not** `WingHarness/latest/`.

Test locally from the repository root (Python 3, Node.js; no signing or upload):

```sh
python3 -I -B -m unittest discover -s extension -p 'test_release*.py'
node --test extension/edge-publish.test.mjs
node extension/build.mjs
TAG=v0.0.48 python3 -I extension/release.py
```

## How it talks to WingHarness

Everything goes over WingHarness's **loopback-only** RPC
(`http://127.0.0.1:<port>`), authenticated with the access token. No request ever
leaves your machine.

- `GET /ping` → `{ "app": "wingharness", "version": "…" }`, no auth. Used to check
  the app is up.
- `POST /add` with `Authorization: Bearer <token>` and
  `{ "url": "...", "headers": { "Cookie": "...", "Referer": "...", "User-Agent": "..." }, "filename": "..." }`.
  Returns the created task, or a non-2xx with `{ "error": "..." }`.
- `POST /pair` with `Content-Type: application/json` and
  `{ "browser": "chrome" | "edge" | "firefox", "extensionId": "<runtime id>", "version": "<manifest version>" }`.
  The browser attaches the extension `Origin` automatically. Returns
  `202 { "id": "...", "expiresInMs": 90000 }`, `403` for a non-extension origin,
  `429` when too many requests are pending, or `503` when the app has no token.
- `GET` or `POST /pair/<id>` (same origin) → `200 { "status": "pending" }`,
  `200 { "status": "approved", "token": "...", "port": 47653 }`,
  `200 { "status": "denied" }`, or `404` when the request is unknown or expired
  (90-second TTL). `/pair*` never returns wildcard CORS headers.

The extension polls `/pair/<id>` with `POST` every second (browsers always send
`Origin` on `POST`) until it is approved, denied or expires, then saves the
returned token and port itself. The "Test connection"
button posts an empty body to `/add`: `401` means the token is wrong, `400` ("no
URL") means the token is right and the app is reachable.

## Troubleshooting

**"WingHarness isn't running" / "Couldn't reach WingHarness".**
The app isn't up, or the port doesn't match. Start WingHarness, check
**Settings → Browser integration** is enabled, and confirm the port there equals the
one in the extension's options (default `47653`). Browser integration only binds
once at startup — if you just changed the port or enabled it, restart the app.

**"Reached WingHarness, but the token is wrong" (401).**
The token in the extension is stale. Open the extension popup and click **Pair
again** to request a fresh pairing, or copy the current token from **Settings →
Browser integration** and paste it in the popup or options page — the app reads
the token on every request, so no restart is needed. If you regenerated it, the
old one stops working everywhere.

**The port is already in use.**
WingHarness logs a warning and keeps running without browser integration (it never
crashes over it). Pick another port in **Settings → Browser integration**, restart
the app, then put the same port in the extension's popup or options page. Only
one process can hold the port.

**Downloads still open the browser's save dialog.**
Auto-capture is off by default — enable **Auto-capture downloads** in the popup
or options page.
Chromium only exposes the download to the extension after the browser has resolved
its redirects, so the dialog may appear first. Turn off Chrome's "Ask where to save
each file before downloading" to suppress it.

**WingHarness receives an HTML page instead of the file.**
Reload the extension from the browser's extensions page so the updated version is
active. The content script no longer intercepts a link based only on its filename;
with auto-capture enabled, let the browser follow the link and redirects. The
extension waits for a real browser download, then sends its original request URL
so WingHarness can follow redirects independently. If using the context menu,
choose the download action on the link.

**Right-click does nothing.**
Check the **Enable WingHarness capture** switch, and that the link is a direct
`http(s)` URL. Streaming media, `blob:` and `data:` URLs can't be handed off —
WingHarness can't re-fetch something that only exists inside the browser — so those
always stay with the browser.

**Nothing arrives in WingHarness.**
Look at the app's download list first (the notification fires when `/add` returns
2xx), then at the app's log for the RPC request. The extension logs to the
background console with a `[wingharness]` prefix: `chrome://extensions` →
**Inspect views: service worker** (Firefox: `about:debugging` → **Inspect**).

## Privacy

See [PRIVACY.md](./PRIVACY.md). Everything the extension collects — the download
URL, the browser's filename, that URL's cookies, the referer and the user-agent —
goes to `127.0.0.1` and nowhere else.

## Layout

```
extension/
  manifest.json            Chrome/Edge/Brave (MV3, service worker)
  manifest.firefox.json    Firefox (MV3, background scripts)
  build.mjs                assembles dist/chrome and dist/firefox, then zips them
  _locales/                UI strings: en, zh_CN (browser-native i18n)
  icons/                   WingHarness logo (SVG + 16/32/48/128 PNG) and moin.svg
  src/
    i18n.js                locale lookup and static data-i18n application
    theme.css              shared palette, type and buttons (mirrors the app)
    shared.js              config + WingHarness API (ping / verify / send / pair), cookie header
    content.js             in-page "start WingHarness" prompt
    background.js          context menu, response/download capture and retry prompt
    prompt.html/.css/.js   fallback popup-window prompt (restricted pages)
    popup.html/.css/.js    toolbar popup: connection status, pairing and toggles
    options.html/.css/.js  full options page: explanations, pairing and About
```

Clicking the toolbar icon opens the popup. Its **Open settings** button, or the
browser's extension menu, opens the options page. The "start WingHarness" prompt
appears in-page over the current tab; on a page that can't host it (a freshly
opened tab before the content script loads, or a browser page like the extension
store) it falls back to a small popup window.

## Credits

Adapted from [moin](https://github.com/exxvius/moin) (MIT). The RPC contract is
byte-compatible with the original; the branding, defaults and the "app isn't
running" flow are WingHarness-specific. The About card shows both repositories,
the two licenses and the original moin icon alongside the WingHarness logo.
