# Privacy Policy — WingHarness download capture

_Last updated: 2026-12-25_

The WingHarness browser extension sends downloads you select, or downloads you
choose to capture automatically, to the WingHarness desktop app on your computer.
**Automatic capture is off by default.** You can use the right-click menu to send
an individual link without enabling automatic capture.

The extension has no analytics or advertising services. It does not send your
browsing or download data to the developer, sell it, or use it for profiling,
credit decisions or lending.

## What the extension processes and why

- **Download activity.** The extension handles download events and your choices
  in its menus and prompts. It can check the download size and status to decide
  whether to hand off a download. After a successful handoff, it may cancel the
  browser's copy and remove that entry from the browser's download list.
- **Links and filenames.** The extension sends the download URL and, when
  available, the suggested filename so the desktop app can request and name the
  file. URLs may contain private identifiers or temporary access tokens.
- **Source page and browser information.** When available, the extension sends
  the referring page URL as `Referer`, along with the browser's `User-Agent`.
  Some sites require these headers to serve a file. The extension does not read
  your full browsing history or record unrelated clicks or keystrokes.
- **Authentication information.** When handing off a download, the extension
  requests cookies matching the download URL and sends any returned cookies to
  the desktop app. This lets the app download files from sites where you are
  signed in. Session cookies can grant access to your account. The extension
  does not ask for your website passwords.
- **Pairing.** When the extension is installed from WingHarness's Settings page,
  the app records a 10-minute installation window for that browser family. The
  extension sends its browser family, extension ID and version to `127.0.0.1`;
  the browser attaches the extension's origin so the app can verify it. WingHarness
  returns its access token once over the same loopback connection. Ordinary store
  installs have no window and receive `403`. No pairing data is sent to any third
  party.

## Where the data goes

The extension sends download details and pairing requests to `http://127.0.0.1`
on the configured port on your computer (default `47653`). It sends the
WingHarness access token with connection tests and download submissions to
authenticate these requests, and receives the token over loopback when you
start the installation from WingHarness's Settings page. Only pair the extension
with a local WingHarness installation you trust.

**The download itself is not local-only.** Your browser may contact the source
site to resolve a link. The desktop app then contacts the download server and
may follow redirects to other hosts. It can use the supplied cookies, referring
page and browser information in download requests. The sites that receive those
requests process them under their own privacy policies.

## Storage, retention and your choices

- **In the browser:** The extension saves the local port, access token, pairing
  state, capture preferences and minimum file size in browser-local extension
  storage. Change these in the extension's popup or options page. Remove the
  extension to clear its local settings.
- **In the desktop app:** WingHarness stores the pairing token in
  `moin/settings.json` and can retain download URLs, filenames and request
  headers, including cookies, in `moin/downloads.db` under its data directory.
  These records support retries and resuming downloads. Treat the directory and
  its backups as sensitive. Do not share them with others.
- **To stop handoffs:** Turn off automatic capture to keep only manual handoffs,
  or disable the extension to stop both. You can also regenerate the token in
  WingHarness under **Settings → Downloads → Browser integration** to revoke
  the old pairing.
- **To remove records:** Delete the relevant tasks in WingHarness. Removing the
  extension or clearing browser history does not delete desktop download records,
  downloaded files or existing backups. Manage those separately.

## Browser permissions

| Permission                                        | Purpose                                                                                                         |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `downloads`, `contextMenus`                       | Detect downloads, offer a right-click action and manage the browser download during handoff.                    |
| `cookies`, host access                            | Support download links across websites, read matching cookies, display handoff prompts and reach the local app. |
| `tabs`                                            | Identify the referring page and display a prompt when the app is unavailable.                                   |
| `storage`                                         | Save pairing and capture settings locally.                                                                      |
| `notifications`                                   | Show handoff status or errors.                                                                                  |
| `webRequest`, `webRequestBlocking` (Firefox only) | Identify attachment responses and intercept eligible downloads before the browser's save dialog.                |

The extension runs code bundled with the package. It does not download and
execute remote code.

## Changes and contact

Updates to this policy will appear in this repository with a new revision date.
For questions, open a [WingHarness issue](https://github.com/Anfioo/WingHarness/issues).
Issues are public. Do not include cookies, access tokens, private URLs, or your
WingHarness data directory.
