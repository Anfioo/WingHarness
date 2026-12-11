# Browser

The **浏览器** (Browser) page browses arbitrary `http` / `https` addresses in
tabs and launches local `.exe` / `.lnk` shortcuts. It is one page in the main
window — it opens no window of its own — and a fresh layout places it in the
sidebar under **工作台** (Workbench). The page has two views: **网页** (Web) and
**应用** (Apps).

Every navigated tab is a native child webview, and every tab shares one WebView2
profile, so a login survives a restart. The module is
[`src-tauri/src/browser`](../../src-tauri/src/browser), a module of the root
crate rather than a workspace crate: every operation needs an `AppHandle`. There
is no upstream project; the plugin page's webview subsystem was read for
behaviour only, and no code was copied.

## Routes and files

| Route | Renders |
| --- | --- |
| `/browser` | The page: the web view (tabs, address bar, page container) and the local-app view |

| Path | Responsibility |
| --- | --- |
| `src/pages/browser/index.tsx` | Page shell: view switch, clear-browsing-data dialog, bookmark channel and `pagehide` cleanup |
| `src/pages/browser/web-view.tsx` | Tab strip, address toolbar, page container and bounds sync |
| `src/pages/browser/apps-view.tsx` | Local-app grid: search, add, edit, delete and launch |
| `src/components/browser/browser-toolbar.tsx` | Back / forward / reload / devtools / address bar / open-external |
| `src/components/browser/blank-page.tsx` | A blank tab's bookmark grid |
| `src/components/browser/bookmark-dialog.tsx` | Create and edit one bookmark |
| `src/components/browser/app-dialog.tsx` | Create and edit one local app |
| `src/hooks/use-browser-tabs.ts` | Tab state machine: add, switch, open, close, first-navigation webview |
| `src/hooks/use-browser-links.ts` | Bookmark store, the `browser:links-changed` subscription and CRUD |
| `src/hooks/use-browser-apps.ts` | Local-app store, the `browser:apps-changed` subscription and CRUD |
| `src/lib/browser-open.ts` | The module-level channel a sidebar bookmark uses to ask for a URL |
| `src/commands/services/browser/` | Typed wrappers over the nineteen `browser_*` commands and their DTOs |
| `src/i18n/locales/browser/` | The `browser.*` namespace, English and Chinese, key-for-key identical |
| `src/lib/sidebar-config.ts` | The `link` leaf kind and its resolution from `links.json` |
| `src/components/app-sidebar.tsx` | Renders a `link` leaf; clicking it goes through `browser-open` |
| `src/windows/sidebar-manager/index.tsx` | The `link` leaf in the manager: label, defaults, icon and drag |
| `src-tauri/src/browser/mod.rs` | Exports, the label family, the tab state table and the isolation notes |
| `src-tauri/src/browser/nav.rs` | The navigation gate |
| `src-tauri/src/browser/webview.rs` | Open / navigate / bounds / visibility / history / close / clear-data |
| `src-tauri/src/browser/links.rs` | `links.json` reads and atomic writes |
| `src-tauri/src/browser/apps.rs` | `apps.json` reads, writes and launch |
| `src-tauri/src/commands/browser.rs` | The nineteen-command thin layer |
| `src-tauri/backup-core/src/catalog/items.rs` | The `core.browser` catalog item |

There is no `standalonePaths` entry and no window record: everything happens in
the main window, and the sidebar group is the existing `workspace`.

## Page structure

```
/browser
├── header        title, subtitle, the Web / Apps switch and Clear browsing data
├── web view
│   ├── tab strip    one tab per page, plus New tab
│   ├── toolbar      back, forward, reload, address bar, open externally
│   └── page slot    the rectangle the active child webview is moved onto
│       └── BlankPage  the bookmark grid, shown while the tab has no webview
├── app view
│   ├── toolbar      search and Add app
│   └── grid         one card per app: icon, name, path, launch, edit, delete
├── BookmarkDialog
└── AppDialog
```

## Web view

- **Tabs** — `Ctrl+T` adds a blank tab, `Ctrl+W` closes the active one, `Ctrl+L`
  focuses the address bar. The shortcuts are scoped to the page's own `div`, not
  registered globally. Closing the active tab selects the one to its left, else
  the one to its right; closing the last tab leaves a fresh blank tab behind.
- **One webview per navigated tab** — a tab's webview label is
  `browser-view-default-<tabId>`. A blank tab has no URL and, deliberately, no
  webview: the native view is created only on the first real navigation. A tab
  that was never navigated therefore costs no renderer process.
- **Switching tabs** — only the active tab's webview is visible; the others are
  hidden with `set_visible(false)` and are never destroyed. Coming back does not
  reload anything. Closing a tab, or leaving the page, is the only path that
  destroys a webview.
- **Address bar** — Enter navigates the active tab. When the tab is still blank
  it calls `browser_open` (the first load); afterwards it calls
  `browser_navigate`. A missing scheme is completed to `https://`. The address
  of the page is polled every 400 ms with `browser_current_url`; a poll result
  never overwrites a draft the user is typing.
- **Resize** — the page slot's rectangle is measured whenever the layout moves
  (window resize, sidebar collapse, an ancestor scroll) and pushed to the active
  webview, so a native view cannot drift away from its placeholder.

## Navigation gate

`nav::is_allowed` runs in two places — when a tab's webview is first created and
on every later navigation — so a hand-typed address and a page's own redirect
both pass through the same check.

- Only `http` and `https` are allowed. `tauri:`, `asset:`, `ipc:`, `file:`,
  `javascript:` and `about:` are refused.
- The app's own origin is refused: `tauri.localhost` and every subdomain of it.
  A page that reached that origin would become Local and inherit the main
  window's command access.
- `localhost` and `127.0.0.1` are ordinary allowed hosts, because that is where
  a local development server lives.
- A bare host is normalized to `https://`. An address that is empty or cannot be
  parsed is refused as unparsable. A malformed scheme such as `ht!tp://x` is
  refused rather than being completed, so a typo cannot invent a host.

A refused address is reported to the UI as a toast and the current page stays
put.

## Session and data

- The browser's WebView2 profile is `<data dir>/browser-webview/default/`. It is
  **separate** from the main window's and the plugin page's profiles, so signing
  into a site in the browser page does not share cookies with either.
- That directory holds **plaintext** cookies, `localStorage` and IndexedDB. It
  lives under the configurable data directory, so it moves with a data-directory
  migration.
- Because it is both large (tens to hundreds of megabytes) and sensitive, it is
  **not** part of backups. See [Backup](#backup).

## Clear browsing data

The header's **Clear browsing data** asks for confirmation, then calls
`browser_clear_data`. Clearing is asynchronous: `clear_all_browsing_data()`
returns once the request has been dispatched, not once the data is gone.

- The UI only says **"Clear requested. Restart the app to finish."** It never
  claims the data is already deleted.
- While any browser webview is still alive, the profile directory is left to
  WebView2 and the report stays `pending`. The directory is removed only when no
  browser webview is left to hold it open.
- When there is nothing to clear (the page has no navigated tab yet), the UI
  says so instead of reporting an error.
- Bookmark and local-app files are user data and are never touched by a clear.

## Bookmarks

- Bookmarks live in `<data dir>/browser/links.json`:
  `{ "version": 1, "links": [ { "id", "url", "label", "createdAt" } ] }`.
  The list is capped at 500 entries and returned in `createdAt` order.
- A sidebar bookmark is a `kind: "link"` leaf inside `sidebar.json`. The leaf
  stores only the bookmark id (plus an optional display name, icon and icon
  colour); the URL and body come from `links.json` when the sidebar resolves the
  leaf. `sidebar.json` therefore keeps `VERSION = 1` and needs no migration.
- A dangling leaf — one whose bookmark was removed from `links.json` — is
  silently skipped by the sidebar. The leaf is kept, not rewritten, so adding
  the same bookmark back makes it reappear.
- Clicking a sidebar bookmark hands its URL to the browser page through the
  module-level `browser-open` channel and then navigates to `/browser`. If a tab
  is already on that URL, it is reused; otherwise a new tab opens. The URL never
  travels through the query string, so the page keeps a single instance with its
  own tabs.
- A bookmark added or edited from the page makes the sidebar leaf appear
  immediately: a successful write emits `browser:links-changed`, which the
  sidebar consumes.
- Writes are atomic: a `.tmp` file is written and synced, then renamed over the
  target. An unreadable file is set aside as `links.json.bak-<unix seconds>`
  before the store falls back to an empty list; a file written by a newer version
  (`version > 1`) is refused and left untouched.

## Local apps

- Local apps live in `<data dir>/browser/apps.json`:
  `{ "version": 1, "apps": [ { "id", "label", "path", "args", "workdir", "icon" } ] }`.
  The list is capped at 500 entries and sorted by `label`, case-insensitively.
- Only `.exe` and `.lnk` paths are accepted. The file picker restricts to those
  extensions and the backend checks again.
- A `.exe` is started with `std::process::Command` — never through a shell —
  with `args` split into one argument array and `workdir` used when set. A `.lnk`
  is handed to the system through `ShellExecuteW`, because only the shell knows
  what the shortcut points at.
- `available` is computed from `Path::exists()` each time the list is read. An
  entry whose path is gone stays in the list, greyed out, and can still be edited
  or removed. Launching it is refused with the `app-missing` code instead of
  attempting a process start.
- The same atomic-write, `.bak-<unix seconds>` recovery and `version > 1`
  refusal rules as bookmarks apply.

## Backup

The `core.browser` catalog item covers the whole `browser/` directory —
`links.json` and `apps.json`. It is present in the light, standard and full
tiers. `browser-webview/` is never backed up: it is large and holds plaintext
session data.

## Security

- `browser-view-*` labels are **never** written into
  `capabilities/default.json`, exactly like `plugin-view-*`. A browser tab has no
  window record of its own, so a page loaded in it has no access to any of the
  app's commands.
- The navigation gate and the app-origin refusal are the only things keeping a
  remote page from reaching a Local origin.
- Logs and error messages never print a full URL query (it can carry a token) or
  an app's `args` verbatim. A blocked navigation logs only the scheme and host;
  a launch logs only the id and the extension.

## Troubleshooting

**A tab fails to open with `webview-unavailable`**
`add_child` must run on the main thread. The command layer dispatches it on the
blocking pool, so this error normally means the main window was not available or
wry refused the child webview. Retry by closing and reopening the tab.

**A `.lnk` will not launch**
The shortcut may need a working directory or an argument the shell cannot supply
here. Point the entry at the target `.exe` instead.

**Still signed in after clearing browsing data**
Clearing is asynchronous. Restart the app to let WebView2 finish; only the
request was made up to that point.

**A sidebar bookmark disappeared**
Its entry is gone from `links.json`. The sidebar leaf is kept and will show
again if a bookmark with the same id is added back.

## Upgrading and rolling back

This build adds the `link` sidebar kind. An **older** build's `SidebarItem` does
not recognize `kind: "link"`, so it fails to parse the saved layout and falls
back to the default layout: **rolling back to a version before this feature
resets the whole sidebar**.

Before rolling back, either remove the bookmark leaves from the layout in the
sidebar manager, or back up `<data dir>/sidebar.json`. Restoring that file after
the rollback brings the layout back.
