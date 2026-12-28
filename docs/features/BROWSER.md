# Browser

The **浏览器** (Browser) page browses arbitrary `http` / `https` addresses in
tabs and launches local `.exe` / `.lnk` shortcuts. It is one page in the main
window — the only window it opens is the small saved-passwords popup — and a
fresh layout places it in the sidebar under **工作台** (Workbench). The page has
two views: **网页** (Web) and **应用** (Apps).

Every navigated tab is a native child webview built directly on wry rather than
through Tauri, and every tab shares one WebView2 profile, so a login survives a
restart. Tauri injects its IPC globals (`__TAURI_INTERNALS__`, `isTauri`) into
every webview it creates, so browser tabs skip that bootstrap entirely — see
[Why the tab webviews bypass Tauri](#why-the-tab-webviews-bypass-tauri). The
module is [`src-tauri/src/browser`](../../src-tauri/src/browser), a module of
the root crate rather than a workspace crate: every operation needs an
`AppHandle`. There is no upstream project; the plugin page's webview subsystem
was read for behaviour only, and no code was copied.

The page also saves website passwords. They live in the credential vault, not in
the browser directory: the toolbar's key button lists the accounts for the
active site and fills one on request, and the vault window imports a browser's
CSV export. See [Saved website passwords](#saved-website-passwords).

## Routes and files

| Route | Renders |
| --- | --- |
| `/browser` | The page: the web view (tabs, address bar, page container) and the local-app view |
| `/browser-credentials` | The standalone saved-passwords popup window (`browser-credentials`) |

| Path | Responsibility |
| --- | --- |
| `src/pages/browser/index.tsx` | Page shell: view switch, clear-browsing-data dialog, bookmark channel and `pagehide` cleanup |
| `src/pages/browser/web-view.tsx` | Tab strip, address toolbar, page container and bounds sync |
| `src/pages/browser/apps-view.tsx` | Local-app grid: search, add, edit, delete and launch |
| `src/components/browser/browser-toolbar.tsx` | Back / forward / reload / devtools / address bar / open-external / saved passwords |
| `src/components/browser/blank-page.tsx` | A blank tab's bookmark grid |
| `src/components/browser/bookmark-dialog.tsx` | Create and edit one bookmark |
| `src/components/browser/app-dialog.tsx` | Create and edit one local app |
| `src/components/browser/credentials-panel.tsx` | The saved-account panel body rendered in the popup window |
| `src/components/browser/credential-dialog.tsx` | Create and edit one website account |
| `src/pages/browser/credentials-window.tsx` | The saved-passwords popup page: panel, account dialog, unlock dialog and auto-sizing |
| `src/lib/browser-credentials-window.ts` | Opening, positioning, closing and query parsing for the popup window |
| `src/hooks/use-browser-tabs.ts` | Tab state machine: add, switch, open, close, first-navigation webview |
| `src/hooks/use-browser-links.ts` | Bookmark store, the `browser:links-changed` subscription and CRUD |
| `src/hooks/use-browser-apps.ts` | Local-app store, the `browser:apps-changed` subscription and CRUD |
| `src/hooks/use-browser-credentials.ts` | Origin matching, the account list's state machine and save / remove / fill |
| `src/lib/browser-open.ts` | The module-level channel a sidebar bookmark uses to ask for a URL |
| `src/commands/services/browser/` | Typed wrappers over the twenty-four `browser_*` commands and their DTOs |
| `src/i18n/locales/<code>/browser.json` | The `browser.*` namespace for every shipped language, key-for-key identical |
| `src/lib/sidebar-config.ts` | The `link` leaf kind and its resolution from `links.json` |
| `src/components/app-sidebar.tsx` | Renders a `link` leaf; clicking it goes through `browser-open` |
| `src/windows/sidebar-manager/index.tsx` | The `link` leaf in the manager: label, defaults, icon and drag |
| `src-tauri/src/browser/mod.rs` | Exports, the tab state table and the isolation notes |
| `src-tauri/src/browser/nav.rs` | The navigation gate |
| `src-tauri/src/browser/webview.rs` | The wry tab webviews: open / navigate / bounds / visibility / history / eval / close / clear-data |
| `src-tauri/src/browser/links.rs` | `links.json` reads and atomic writes |
| `src-tauri/src/browser/apps.rs` | `apps.json` reads, writes and launch |
| `src-tauri/src/browser/credentials.rs` | Origin and field keys, the CSV parser, list / save / remove / fill / import |
| `src-tauri/src/commands/browser.rs` | The twenty-four-command thin layer |
| `src-tauri/backup-core/src/catalog/items.rs` | The `core.browser` catalog item |

`/browser` is a page of the main window: it has no `standalonePaths` entry and
no window record, and the sidebar group is the existing `workspace`. The
saved-passwords popup is the one standalone route this feature opens
(`/browser-credentials`); its `browser-credentials` window is created on demand
by the frontend and is listed in `capabilities/default.json` but not in
`tauri.conf.json`, and it is denied to the window-state plugin so every open
starts from the toolbar button's rectangle.

## Page structure

```
/browser
├── header        title, subtitle, the Web / Apps switch and Clear browsing data
├── web view
│   ├── tab strip    one tab per page, plus New tab
│   ├── toolbar      back, forward, reload, address bar, open externally, saved passwords
│   └── page slot    the rectangle the active child webview is moved onto
│       └── BlankPage  the bookmark grid, shown while the tab has no webview
├── app view
│   ├── toolbar      search and Add app
│   └── grid         one card per app: icon, name, path, launch, edit, delete
├── BookmarkDialog
└── AppDialog

/browser-credentials (separate window, anchored under the toolbar key button)
├── CredentialsPanelBody  the accounts saved for the active origin
├── CredentialDialog      create / edit one account
├── delete confirmation   inside CredentialsPanelBody
└── VaultUnlockDialog     the shared vault unlock prompt
```

## Web view

- **Tabs** — `Ctrl+T` adds a blank tab, `Ctrl+W` closes the active one, `Ctrl+L`
  focuses the address bar. The shortcuts are scoped to the page's own `div`, not
  registered globally. Closing the active tab selects the one to its left, else
  the one to its right; closing the last tab leaves a fresh blank tab behind.
- **One webview per navigated tab** — each tab is a wry child webview keyed by
  its tab id, not a Tauri webview (see [Why the tab webviews bypass
  Tauri](#why-the-tab-webviews-bypass-tauri)). A blank tab has no URL and,
  deliberately, no webview: the native view is created only on the first real
  navigation. A tab that was never navigated therefore costs no renderer
  process.
- **Switching tabs** — only the active tab's webview is visible; the others are
  hidden with `set_visible(false)` and are never destroyed. Coming back does not
  reload anything.
- **Switching to the Apps view** — the web view stays mounted so its tabs are
  kept; the native pages are hidden while the Apps view shows and shown again on
  return, without reloading.
- **Leaving the page** — in-app navigation is a router swap, so no document
  unload (`pagehide`) fires. The page's unmount cleanup closes every tab owned by
  this document; with page caching on the page stays mounted and the active-tab
  visibility rule hides the native pages instead. Closing a tab, leaving the
  unmounted page and a full document unload are the only paths that destroy a
  webview.
- **Overlays** — a native child page paints above the DOM, so the page hides
  itself with `set_visible(false)` while a page-level dialog is open (the
  bookmark dialog and the clear-data confirmation). The saved-passwords panel is
  a separate window, so opening it or filling an account no longer hides the
  native page.
- **Address bar** — Enter navigates the active tab. When the tab is still blank
  it calls `browser_open` (the first load); afterwards it calls
  `browser_navigate`. A missing scheme is completed to `https://`. The address
  of the page is polled every 400 ms with `browser_current_url`; a poll result
  never overwrites a draft the user is typing.
- **Resize** — the page slot's rectangle is measured whenever the layout moves
  (window resize, sidebar collapse, an ancestor scroll) and pushed to the active
  webview, so a native view cannot drift away from its placeholder.

### Why the tab webviews bypass Tauri

Tauri defines `window.__TAURI_INTERNALS__` and `window.isTauri` in every webview
it creates, child webviews included, and defines them non-configurably, so an
initialization script cannot remove them. A site that is itself a Tauri app
sees those globals, takes itself for its desktop build and calls commands this
app does not have; the ACL refuses them and the site fails to start
(`https://dbx.anfioo.com` is one). A browser tab has no use for Tauri's IPC, so
its webview is created with `wry` directly on the main window instead of
through Tauri: the page gets no Tauri globals and no IPC surface at all.

The cost is that the module owns the wry view itself: every operation is
marshalled to the main thread with `AppHandle::run_on_main_thread`, the views
live in main-thread thread-local storage, and they are dropped when the main
window is destroyed or the app exits. The `devtools` feature, the window theme
and the navigation handler are wired the way Tauri would wire them. The same
module also backs the server manager's tunneled browser tabs: `browser_open`
names the parent window (`main` or `server-manager`), and tab sweeps and
window-destroyed cleanup are scoped per window so the two tab sets never touch
each other (see [SERVERS.md](./SERVERS.md)).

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
  leaf. The layout schema is version 2 and stores every text per language (see
  [I18N.md](../I18N.md)); the bookmark leaf itself needed no migration.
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

## Saved website passwords

Website accounts are vault entries, not browser files. The password is encrypted
by [`vault-core`](../../src-tauri/vault-core) exactly like a server or mail
password, so the vault's lock, idle timeout, "remember this device" and backup
rules apply unchanged. The browser module only reads and writes through the
vault engine.

### Panel

The toolbar's key button opens the panel for the **active tab's origin** in its
own frameless, always-on-top popup window (`browser-credentials`). It is
disabled until the tab has loaded a page. The popup is anchored with its right
edge on the key button and its top just below it, sizes itself to its content,
and closes on Escape, on losing focus (unless a dialog inside it is open), after
a successful fill, and whenever the tab or origin changes, the Apps view is
selected or the browser page is left — so one site's accounts are never left on
screen over another.

The popup's query string carries only the tab id, the origin and the insecure
flag; no username or password is ever passed to it.

| State | What the panel shows |
| --- | --- |
| Vault not set up | "The vault has not been set up yet." and a button that opens the vault window |
| Vault locked | "Unlock the vault to use saved passwords." and an Unlock button (the shared unlock dialog) |
| Loading | A spinner |
| No accounts | The empty state and **Save account** |
| Accounts | One row per account: username (or the placeholder), label, update time, Fill, Edit, Delete |

- **Save account** opens the account dialog inside the popup; the popup widens
  and grows while it is open. The origin is not editable there: it is fixed by
  the tab, so moving an account to another site means deleting it and adding it
  again.
- **Edit** leaves the password field empty with the hint "Leave empty to keep the
  current password"; an empty field on create is refused.
- **Delete** asks for confirmation first, in the same popup.
- **Manage in vault** opens the vault window, where the same entries are listed
  under the `浏览器` (Browser) group, and closes the popup.
- A page served over plain `http` gets a warning line: filling there sends the
  password in clear text. Saving and filling still work.
- The popup is a window of its own, so the browser page's native child webview
  stays visible behind it and is never hidden with `browser_set_visible(false)`
  for the panel or the account dialog. A successful fill closes the popup and
  shows "Fill requested." in the main window; failures are toasted in the popup.

### Data model

| Field | Value |
| --- | --- |
| `module` | `browser` |
| `ownerId` | The normalized origin, e.g. `https://example.com` or `http://localhost:3000` |
| `field` | `password` when the username is empty, otherwise `password:<username>` |
| `kind` | `password` |
| `label` | The user's label; an empty label falls back to the host |
| `username` | The account name, or `null` for a password-only site |
| `value` | The password, encrypted on disk |

- The origin is **scheme + host + port**: the host is lowercased, default ports
  (80/443) are omitted, non-default ports and IPv6 brackets are kept, and only
  `http` / `https` are accepted. `https://Example.com:443/x` becomes
  `https://example.com`.
- Matching is exact string equality everywhere — list, save, fill and import
  deduplication. There is no subdomain wildcard, so `accounts.example.com` never
  matches `evil.example.com`.
- One origin can hold several accounts; each gets its own entry id,
  `browser:<origin>:<field>` (for example
  `browser:https://example.com:password:alice`). The id is a key only; the
  origin itself contains colons, so nothing parses an id back apart.
- Editing the username moves the account: the new entry is written first, then
  the old one is removed, so a failure never loses the account. Editing the
  username in the **vault window's** generic editor does not change `field` (the
  row keeps its id until the browser panel saves that account again). This is a
  display-level difference, documented in [Vault](./VAULT.md).

### Filling

Filling happens only when the user presses **Fill** on one account.

1. The backend finds the tab's webview and reads its current address.
2. The address's origin must equal the entry's `ownerId`; otherwise the command
   fails with `origin-mismatch` and nothing is written into the page.
3. The password is read from the vault (`vault-locked` while it is locked; the
   frontend shows the global unlock dialog and retries once).
4. A self-executing script is injected with `webview.eval`. The username and
   password are JSON string literals, so quotes or backslashes cannot break out
   of the script; the script carries no Tauri API.

The script:

- fills the first **visible**, enabled, not read-only `input[type=password]`,
- picks a username field among the visible text/email/tel inputs before it,
  preferring a name/id/autocomplete/placeholder that hints at user, email, login,
  account or phone,
- sets the value through the native value setter and dispatches `input` and
  `change`, so React-controlled forms see the change,
- never calls `form.submit()`, never clicks a button and never presses Enter.

The UI only says **"Fill requested."** — the backend injected the values, but
whether the page's own JavaScript accepts them is the page's business.

Known limits:

- Only the **top-level document** is touched; inputs inside iframes are not
  filled.
- Only the **first** visible password input is filled. A change-password page
  with two password fields can therefore get the wrong one.
- A first step that asks for the username only is filled with the username;
  after the page navigates, press Fill again for the password.
- Non-standard controls, Shadow DOM inputs and pages that render their form after
  the click may ignore the script.
- The username heuristic can pick the wrong text box on an unusual form.
- There is no auto-fill on page load, no auto-submit and no submission on Enter.

### CSV import

The import lives in the **vault window** (its header's **Import CSV** button),
because bulk management belongs there. It accepts the exports of:

| Browser | Header |
| --- | --- |
| Chrome | `name,url,username,password` (a trailing `note` is allowed) |
| Edge | `name,url,username,password` |
| Firefox | `url,username,password` |

- The file must be UTF-8; a UTF-8 BOM is allowed. Any other encoding is refused
  with `invalid-input` rather than guessed.
- Parsing follows RFC 4180: quoted fields may contain commas and newlines, `""`
  is one quote, and records end with LF or CRLF.
- The first row is treated as a header when it names `url` / `origin` /
  `website`, `username` / `user` / `login` and `password` / `pass`
  (case-insensitively). Without such a header the columns are read by position:
  `0 = url, 1 = username, 2 = password`.
- A row whose URL is not http(s) counts as `invalidUrl`; an empty password (or
  one over 4096 characters) counts as `invalidRow`.
- Limits: 10 MiB per file, 10,000 records, 8192 characters per field. Hitting a
  limit stops the parse and sets `truncated`; everything read up to that point
  is kept.
- Duplicates are decided by `(origin, field)`. The first occurrence in the file
  wins and later ones count as `duplicateInFile`. An account the vault already
  has counts as `alreadyPresent` and is **never overwritten**.
- The report carries `total`, `imported`, `alreadyPresent`, `duplicateInFile`,
  `invalidUrl`, `invalidRow` and a `truncated` flag. It never echoes a row or a
  password.
- All writes go through one `vault::set_many` call, so a failure leaves the
  vault exactly as it was.
- The CSV is plaintext. The dialog says so and asks the user to delete the
  source file after importing. The app does not copy, move or delete it.

A successful save, removal or import emits `browser:credentials-changed` with
`{ origins: string[] }` and `vault:changed`, so the browser panel and the vault
window refresh without a manual reload. The panel also listens to
`vault:changed`, so an edit made in the vault window shows up on return.

### Security boundary

- The remote page can read every value written into its own DOM. That is
  inherent to filling a form; the risk is limited by making the action explicit
  and never automatic.
- The password never reaches the main page's React code. `browser_credentials_list`
  returns metadata only, and `browser_credential_fill` reads the secret in the
  backend and evaluates it in the tab's webview.
- The fill script contains no `__TAURI_INTERNALS__` access, so a filled page
  gains nothing it did not already have. Browser tabs have no Tauri command
  access at all (see [Security](#security)).
- The origin is re-checked immediately before reading the secret and again by
  exact string comparison; a tab that has navigated away is refused.
- Passwords and CSV rows are never logged and never written to a temporary file.
- The vault window's **Reveal** and **Copy** still require its viewing session;
  the browser commands use the module-level secret functions and do not need the
  window session.

### Rolling back

The vault format stays v1 and its header, KDF and AEAD are unchanged. What
changes is the `module` value: an **older build does not know `browser` and
fails to deserialize an entry that uses it, so rolling back after saving a
website password makes the vault fail to open.** There is no automatic
downgrade. Before rolling back, delete the browser entries from the vault
window, or keep the older build's vault backup (`.bak`).

## Backup

The `core.browser` catalog item covers the whole `browser/` directory —
`links.json` and `apps.json`. It is present in the light, standard and full
tiers. `browser-webview/` is never backed up: it is large and holds plaintext
session data.

Website passwords are **not** in this item. They are vault entries, so the
separate `vault.file` item carries them in the same encrypted form as every other
credential; its backup and restore rules are unchanged.

## Security

- Browser tabs are not Tauri webviews at all: they are raw wry child webviews,
  so Tauri's IPC bootstrap is never injected into them. A page loaded in one
  has no `__TAURI_INTERNALS__`, no `isTauri` and no command surface. The
  `browser-view-*` label family stays absent from `capabilities/default.json`
  as well, because no Tauri webview carries it.
- The navigation gate and the app-origin refusal are the only things keeping a
  remote page from reaching a Local origin.
- Logs and error messages never print a full URL query (it can carry a token) or
  an app's `args` verbatim. A blocked navigation logs only the scheme and host;
  a launch logs only the id and the extension.
- Website passwords never enter the main window's JavaScript: the panel receives
  metadata, the credentials popup receives only the tab id, origin and insecure
  flag, and the backend injects the secret into the tab. The plaintext exists
  only in the encrypted vault, backend memory, the `eval` string and the page's
  own inputs — see [Security boundary](#security-boundary).
- Passwords, usernames and CSV rows are never logged, and an import does not
  copy the source file.

## Troubleshooting

**A tab fails to open with `webview-unavailable`**
The webview is created on the main thread from the blocking command layer, so
this error normally means the main window was not available, the profile
directory could not be created, or wry refused the child webview. Retry by
closing and reopening the tab.

**A `.lnk` will not launch**
The shortcut may need a working directory or an argument the shell cannot supply
here. Point the entry at the target `.exe` instead.

**Still signed in after clearing browsing data**
Clearing is asynchronous. Restart the app to let WebView2 finish; only the
request was made up to that point.

**A sidebar bookmark disappeared**
Its entry is gone from `links.json`. The sidebar leaf is kept and will show
again if a bookmark with the same id is added back.

**The panel says the vault is locked**
Unlock it with the panel's button. While it is locked the backend cannot read a
password, so listing shows the locked state and filling is refused with
`vault-locked` until it is unlocked.

**The panel says the vault has not been set up**
There is no vault yet. Open the vault window from the panel and create it there;
the password is chosen in that window.

**Fill does nothing**
The page may keep its login form in an iframe, use a non-standard control or
render it after the click. Open the vault window and copy the password instead.
A change-password page can also have more than one password input, and only the
first visible one is filled.

**A CSV import is refused as not UTF-8**
Re-export the file from the browser; the export is UTF-8. The app does not guess
the encoding, because a wrong guess would write garbled passwords into the
vault.

**The import report says the file was truncated**
The file exceeded one of the limits (10 MiB, 10,000 records, 8192 characters per
field). Split the export and import the parts; everything read before the limit
was imported.

## Upgrading and rolling back

This build adds the `link` sidebar kind. An **older** build's `SidebarItem` does
not recognize `kind: "link"`, so it fails to parse the saved layout and falls
back to the default layout: **rolling back to a version before this feature
resets the whole sidebar**.

Before rolling back, either remove the bookmark leaves from the layout in the
sidebar manager, or back up `<data dir>/sidebar/sidebar.json`. Restoring that file after
the rollback brings the layout back.

Saved website passwords have a second, sharper rollback risk: an older build
cannot read the `browser` vault module and the vault then fails to open at all.
Delete those entries in the vault window before rolling back. See
[Rolling back](#rolling-back).
