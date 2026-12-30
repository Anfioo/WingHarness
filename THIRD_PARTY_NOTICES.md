# Third-Party Notices

WingHarness — Copyright (C) 2026 Anfioo

WingHarness is distributed under the GNU Affero General Public License, version
3 only (AGPL-3.0-only); see [LICENSE](./LICENSE). This file records the
third-party work redistributed with it and the terms each part keeps. It does
not alter the license of the project's own code.

The English text of this file is authoritative; a Chinese translation is in
[THIRD_PARTY_NOTICES.zh-CN.md](./THIRD_PARTY_NOTICES.zh-CN.md). The inventory of
every upstream project that has been read, ported or only referenced —
including the ones whose code is **not** in this repository — is
[docs/UPSTREAM_PROJECTS.md](./docs/UPSTREAM_PROJECTS.md).

---

## 1. Source projects

### Argus

- Project: [Argus](https://github.com/Ray-lea/Argus)
- Version: 0.3.4
- License: AGPL-3.0-or-later
- License text: [LICENSE](./LICENSE) — the same AGPL-3.0 text this project uses

Argus
Copyright (c) Argus contributors
Licensed under the GNU Affero General Public License v3.0.
Portions of argus-core and argus-service are adapted from Argus.

`src-tauri/argus-core` is the sampling and process-control engine behind the
task manager page; `src-tauri/argus-service` is its optional privileged Windows
service. The ported portions keep Argus's AGPL-3.0-or-later terms, and the
combined work is distributed under AGPL-3.0-only. The startup, connections and
history modules are adapted from Argus, as are the service catalogue, the
connection-reset operation, the file-lock queries and the handle-scan helper.
The PawnIO driver, sensor service, Task Manager replacement, admin helpers and
the rules module were not carried over. See `src-tauri/argus-core/UPSTREAM.md` and
`src-tauri/argus-service/UPSTREAM.md` for the porting records.

### angkorgit

- Project: [angkorgit](https://github.com/cheat2001/angkorgit)
- License: MIT
- License text: [licenses/AngKorGit-LICENSE.txt](./licenses/AngKorGit-LICENSE.txt)

`src-tauri/git-core` — the engine behind the Git repository window — is adapted
from angkorgit. Sixteen files were byte-identical at import; the crate is now
maintained here as first-party code.

### cc-switch

- Project: [cc-switch](https://github.com/farion1231/cc-switch)
- License: MIT
- License text: [licenses/cc-switch-LICENSE.txt](./licenses/cc-switch-LICENSE.txt)

`src-tauri/src/ccs` and the CC Switch page implement the same provider model for
19 AI coding CLIs and read cc-switch's SQLite database
(`~/.cc-switch/cc-switch.db`). The per-app `settings_config` shapes follow
upstream, and `src-tauri/src/ccs/patch/jsonc_patch.rs` is adapted from its
`jsonc_document.rs` so OpenCode and Qoder JSONC files keep their comments and
trailing commas. The `hermes.png`, `antigravity.svg` and `zcode.png` icons are
copied from the upstream project.

```
cc-switch
Copyright (c) 2025 Jason Young
Licensed under the MIT License.
Portions of the provider model, per-app configuration shapes and JSONC document
handling are adapted from cc-switch.
```

### devdeck

- Project: [n0t4u404/tauri-plugin-devdeck](https://github.com/n0t4u404/tauri-plugin-devdeck)
- Version: 1.0.0
- License: MIT
- License text: [licenses/devdeck-LICENSE.txt](./licenses/devdeck-LICENSE.txt)

`src-tauri/vendor/tauri-plugin-devdeck` is the published 1.0.0 crate, vendored
unchanged after the crate and its repository were withdrawn; it is the
development-only resource monitor registered in debug builds. See
`src-tauri/vendor/tauri-plugin-devdeck/UPSTREAM.md`.

### Frpilot

- Project: [Frpilot](https://github.com/leapfu/frpilot)
- Version: 1.0.0
- License: MIT
- License text: [licenses/Frpilot-LICENSE.txt](./licenses/Frpilot-LICENSE.txt)

Copyright (c) leapfu. Portions of the frpc process manager, TOML generator,
runtime discovery and log handling are adapted from Frpilot. SQLite persistence,
keyring credential storage and the official runtime downloader from the upstream
project were not ported.

### jetbrains-cc-gui

- Project: [jetbrains-cc-gui](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui)
- License: MIT
- License text: [licenses/jetbrains-cc-gui-LICENSE.txt](./licenses/jetbrains-cc-gui-LICENSE.txt)

The Claude chat page and `src-tauri/src/commands/claude_history.rs` are a
behaviour port of jetbrains-cc-gui; one generic helper (`cn.ts`) was copied.

### Kivo

- Project: [Kivo](https://github.com/TrisH0x2A/Kivo)
- Version: 0.4.1 (commit `10a6e48`, 2026-10-09)
- License: MIT
- License text: [licenses/Kivo-LICENSE.txt](./licenses/Kivo-LICENSE.txt)

```
Kivo
Copyright (c) 2026 TrisH0x2A
Licensed under the MIT License.
Portions of src-tauri/api-core/src/kivo and src/lib/api-core/kivo are adapted from Kivo.
```

`src-tauri/api-core/src/kivo/{models,import,export}.rs` and
`src/lib/api-core/kivo/http-ui.js` are direct copies with MIT attribution headers
and only minimal module-path rewrites. First-party bridge, adapter, command and
UI layers connect them to this app's workspace model, adding target selection,
optimistic locking, optional redaction and plain-text credential warnings.
GraphQL, gRPC, WebSocket, Socket.IO and SSE request modes, scripts, load testing,
OAuth, cookies and encrypted credential storage were not carried over. See
`src-tauri/api-core/UPSTREAM.md` for the porting record.

### MangoDisk

- Project: [MangoDisk](https://github.com/harry0703/MangoDisk)
- Version: 1.2.2
- License: GPL-3.0-only
- License text: [licenses/GPL-3.0.txt](./licenses/GPL-3.0.txt)
- Copyright: the MangoDisk contributors.

The system tools module (`src-tauri/systools-core` and the systools pages) is
derived from MangoDisk: disk analysis, duplicate files, large files, startup
items, application uninstall / leftovers, and system settings. Ten files were
byte-identical at import. Those portions remain under GPL-3.0-only, and the
full GPL text is in [licenses/GPL-3.0.txt](./licenses/GPL-3.0.txt); the
combined work is distributed under AGPL-3.0-only. The ported subsystem is
Windows-only; macOS and Linux code paths were not carried over.

### McpHub

- Project: [McpHub](https://github.com/Soflutionltd/McpHub)
- License: MIT
- License text: [licenses/McpHub-LICENSE.txt](./licenses/McpHub-LICENSE.txt)

`src-tauri/src/mcphub` is adapted from McpHub; every source file keeps its
attribution header.

### Microsoft Windows Console ConPTY

- Package: [Microsoft.Windows.Console.ConPTY 1.25.260930003](https://www.nuget.org/packages/Microsoft.Windows.Console.ConPTY/1.25.260930003)
- Copyright (c) Microsoft Corporation. All rights reserved.
- License: [MIT](./licenses/Microsoft-ConPTY-LICENSE.txt)

Windows builds include the unmodified `conpty.dll` and `OpenConsole.exe` pairs
and `LICENSE.txt` under `resources/conpty`. See
[`UPSTREAM.md`](./src-tauri/resources/conpty/UPSTREAM.md) for provenance.

### mise_gui

- Project: [mise_gui](https://github.com/likaia/mise_gui)
- Version: 1.0.8 (commit `db111d7`)
- License: MIT
- License text: [licenses/mise_gui-LICENSE.txt](./licenses/mise_gui-LICENSE.txt)

mise_gui (https://github.com/likaia/mise_gui)
Copyright (c) 2026 likai
Licensed under the MIT License.
Portions of the mise CLI probing, tool/version queries, project coverage scan,
configuration parsing and the overview/tools/projects/config UI are adapted
from mise_gui.

`src-tauri/mise-core` is the engine behind the environment page. The upstream
implementation is Dart (Flutter services and pages); this port rewrites the
service layer in Rust and the UI in React behind sixteen Tauri commands, and
keeps no Dart code. GUI self-update, app update, window chrome, the tray, mock
services, Dart tests, configuration watching, login-shell probing and old-data
migration were not carried over. Configuration writes add a preview / whitelist
/ backup / atomic-write path. See `src-tauri/mise-core/UPSTREAM.md` for the
porting record.

### moin

- Project: [moin](https://github.com/exxvius/moin)
- Version: 0.4.0
- License: MIT
- License text: [licenses/moin-LICENSE.txt](./licenses/moin-LICENSE.txt)

moin (https://github.com/exxvius/moin)
Copyright (c) 2026 moin contributors
Licensed under the MIT License.
The download engine, segmented `Range` transfer, task store, aria2 backend,
category rules, download/category/settings UI and browser capture extension are
adapted from moin.

`src-tauri/moin-core` is the engine behind the download page. It is reworked for
this app: upstream runs its engine in a separate `moin-daemon` process reached
over loopback HTTP, while this port embeds the engine inside the Tauri process
and drives it through commands and events. The extension-only `/ping` and `/add`
loopback RPC remains in `rpc.rs`; `extension/` carries the adapted MV3 source.
BitTorrent, media scraping, self-update, old-data migration and in-app aria2c
installation were not carried over. See `src-tauri/moin-core/UPSTREAM.md` for
the porting record.

### OneMail

- Project: [OneMail](https://github.com/zhihui-hu/one-mail)
- Version: 0.1.0 (commit `181ccb6`)
- License: AGPL-3.0-only
- License text: [LICENSE](./LICENSE)

OneMail / Copyright (c) Huzhihui / Licensed under the GNU Affero General Public
License v3.0 only (AGPL-3.0-only). The upstream repository has no `LICENSE`
file; its README states the licence.

`src-tauri/one-mail-core` and the `/one-mail` page are adapted from OneMail:
the account model and provider presets, IMAP synchronisation, MIME parsing,
SMTP sending, conversation aggregation, the composer, the outbox and the
sanitized reading view, including the message-HTML preparer, the HTML-to-text
conversion and the conversation layout. The crate is reworked for this app's
storage, command and UI layers; no upstream file is byte-identical. OAuth, the
Gmail and Graph sync providers, the AI assistant, backup/restore, the background
supervisor and the upstream window helpers were not carried over. The provider
marks under `src/assets/one-mail/provider-icons/` come from the same upstream
set; the Simple Icons marks are CC0-1.0 and the Outlook and NetEase favicons are
used only to identify those services. WingHarness as a whole is AGPL-3.0-only;
the files under `src-tauri/one-mail-core/` keep their attribution headers, and
`src-tauri/one-mail-core/UPSTREAM.md` records the modifications.

### openidea

- Project: [openidea](https://github.com/l0ng-ai/openidea)
- Version: 0.1.37
- License: Apache-2.0
- License text: [licenses/Apache-2.0.txt](./licenses/Apache-2.0.txt)

Portions of the database feature — the SQL lexer, dialect, analysis, completion,
formatting, DDL generation, the result grid with its search bar and side panel,
the object tree's groups and context menus, the workspace tab strip and query
plans — are adapted from openidea. Copyright (c) the openidea authors, licensed
under the Apache License, Version 2.0.

`src-tauri/db-core` and the database pages are ported from openidea's
`crates/ide-db`: data sources, connections, introspection, multi-statement query
execution, table paging and row editing, DDL generation, completion and query
plans. The SSH tunnelling, SQL Server, ClickHouse and Oracle paths, the `specta`
type generation, the keychain password store and the chart view were not carried
over. See `src-tauri/db-core/UPSTREAM.md` and
`src/pages/database/UPSTREAM.md` for the porting record.

### OrcaSVN

- Project: [OrcaSVN](https://github.com/wustites/OrcaSVN)
- License: MIT
- License text: [licenses/OrcaSVN-LICENSE.txt](./licenses/OrcaSVN-LICENSE.txt)

`src-tauri/svn-core` and the SVN workspace pages are ported wholesale from
OrcaSVN, as stated in `svn-core/src/lib.rs`.

### ScoopInstaller/Install

- Project: [ScoopInstaller/Install](https://github.com/ScoopInstaller/Install)
- License: Unlicense (public domain)
- License text: [licenses/ScoopInstaller-Install-UNLICENSE.txt](./licenses/ScoopInstaller-Install-UNLICENSE.txt)

`src-tauri/resources/scoop/install.ps1` is the upstream installer, bundled
unchanged so installing Scoop never has to download the script first. The Scoop
page runs it from the data directory; it is not modified. SHA-256 at import:
`94f983b190438311e006b957db7c8422709e0ba62a6c2ac04e278164108f2512`.

### shaic

- Project: [shaic](https://github.com/dariocurr/shaic)
- Version: v0.3.0
- License: MIT
- License text: [licenses/shaic-LICENSE.txt](./licenses/shaic-LICENSE.txt)

`src-tauri/agent-sync-core` derives from the `core/` crate of shaic; fifty-one
files were byte-identical at import. The crate is now a first-party engine and is
edited here. See `src-tauri/agent-sync-core/UPSTREAM.md` for the porting record.

### SpacePreview

- Project: [SpacePreview](https://github.com/likehao19/SpacePreview)
- Version: 0.10.22
- License: MIT
- License text: [licenses/SpacePreview-LICENSE.txt](./licenses/SpacePreview-LICENSE.txt)

SpacePreview / Copyright (c) 2026 likehao19 / Licensed under the MIT License.
Portions of the preview engines, viewers and Windows Space integration are
adapted from SpacePreview. `src-tauri/space-preview-core` is the Rust side
(file inspection and ranged reads, text write-back with encodings, HTML
resources, PowerPoint conversion, system icons and the Windows space agent);
`src/lib/space-preview` and `src/components/space-preview` are the ported format
engines, Web Worker, viewers and scoped stylesheet, behind the upgraded File
Preview page, the standalone preview window and the editors' preview tabs. The
CAD, 3D-model, RAW-image, design-thumbnail and Graphviz (EPL-2.0) branches were
not carried over. See `src-tauri/space-preview-core/UPSTREAM.md` and
`src/components/space-preview/UPSTREAM.md`.

### TizuMark

- Project: [TizuMark](https://github.com/tizuio/TizuMark-Markdown-Editor)
- License: GPL-3.0-only
- License text: [licenses/GPL-3.0.txt](./licenses/GPL-3.0.txt)
- Copyright: the TizuMark contributors.

The Markdown editor module (`src-tauri/md-editor-core` and the md-editor pages)
is a port of TizuMark. Its native PDF export (WebView2 `PrintToPdf`, built on
`webview2-com` / `windows`), outline extraction and export approach are
substantial ports and remain under GPL-3.0-only, included in the combined
AGPL-3.0-only work. The frontend is a rewrite for React 19 and CodeMirror 6
rather than a copy of TizuMark's implementation.

### tweakcn

- Project: [tweakcn](https://tweakcn.com) — [jnsahaj/tweakcn](https://github.com/jnsahaj/tweakcn)
- License: Apache-2.0
- License text: [licenses/tweakcn-LICENSE.txt](./licenses/tweakcn-LICENSE.txt)

`src/lib/theme/presets.json` is a snapshot of the themes tweakcn publishes,
generated by `scripts/fetch-theme-presets.mjs` (`pnpm themes:fetch`). The file
carries colour-token data only — no upstream source code.

### use-claude

- Project: [use-claude](https://github.com/ekaone/use-claude)
- License: MIT
- License text: [licenses/use-claude-LICENSE.txt](./licenses/use-claude-LICENSE.txt)

`src/lib/use-claude` is vendored from the `@ekaone/use-claude` package; its
headers keep the attribution.

### XTerm

- Project: [XTerm](https://github.com/Rockytkg/XTerm)
- Version: 1.0.6
- License: MIT
- License text: [licenses/XTerm-LICENSE.txt](./licenses/XTerm-LICENSE.txt)

The SSH / SFTP backend of the server manager module (`src-tauri/server-core`) is
a trimmed rewrite carrying over XTerm's `russh` / `russh-sftp` usage, host-key
fingerprinting (`ring` SHA-256, unpadded base64, `SHA256:` prefix) and connection
timeouts. The Vue frontend was not copied; this application's UI is React.

---

## 2. Bundled libraries

The tables below list the direct dependencies redistributed inside the built
application. Exact versions are pinned by `pnpm-lock.yaml` and
`src-tauri/Cargo.lock`. Transitive dependencies resolve from the same two
lockfiles; the ones that are not under a permissive licence are called out after
the Rust table. Each dependency ships its own license text in `node_modules` or
its crate source.

### JavaScript / TypeScript

| Package | License |
|---------|---------|
| `7z-wasm` | LGPL + unRAR restriction — see §3 |
| `@asciidoctor/core` | MIT |
| `@codemirror/commands` | MIT |
| `@codemirror/lang-markdown` | MIT |
| `@codemirror/language` | MIT |
| `@codemirror/search` | MIT |
| `@codemirror/state` | MIT |
| `@codemirror/view` | MIT |
| `@dnd-kit/core` | MIT |
| `@dnd-kit/sortable` | MIT |
| `@dnd-kit/utilities` | MIT |
| `@kenjiuno/msgreader` | Apache-2.0 |
| `@lezer/highlight` | MIT |
| `@mind-elixir/import-xmind` | MIT |
| `@tailwindcss/vite` | MIT |
| `@tanstack/react-virtual` | MIT |
| `@tauri-apps/api` | MIT OR Apache-2.0 |
| `@tauri-apps/plugin-dialog` | MIT OR Apache-2.0 |
| `@tauri-apps/plugin-global-shortcut` | MIT OR Apache-2.0 |
| `@tauri-apps/plugin-opener` | MIT OR Apache-2.0 |
| `@tauri-apps/plugin-process` | MIT OR Apache-2.0 |
| `@tauri-apps/plugin-window-state` | MIT OR Apache-2.0 |
| `@xterm/addon-fit` | MIT |
| `@xterm/xterm` | MIT |
| `ag-psd` | MIT |
| `buffer` | MIT |
| `cfb` | Apache-2.0 |
| `chart.js` | MIT |
| `class-variance-authority` | Apache-2.0 |
| `clsx` | MIT |
| `cmdk` | MIT |
| `cn` | MIT |
| `codelet` | MIT |
| `comlink` | Apache-2.0 |
| `docx-preview` | Apache-2.0 |
| `dompurify` | MPL-2.0 OR Apache-2.0 |
| `exceljs` | MIT |
| `fast-xml-parser` | MIT |
| `fflate` | MIT |
| `fzstd` | MIT |
| `highlight.js` | BSD-3-Clause |
| `i18next` | MIT |
| `i18next-browser-languagedetector` | MIT |
| `icojs` | MIT |
| `jszip` | MIT OR GPL-3.0-or-later |
| `katex` | MIT |
| `libarchive.js` | MIT |
| `lottie-web` | MIT |
| `lucide-react` | ISC |
| `mammoth` | BSD-2-Clause |
| `marked` | MIT |
| `mermaid` | MIT |
| `mind-elixir` | MIT |
| `node-unrar-js` | MIT |
| `opentype.js` | MIT |
| `papaparse` | MIT |
| `pdfjs-dist` | Apache-2.0 |
| `postal-mime` | MIT-0 |
| `pptxviewjs` | MIT |
| `radix-ui` | MIT |
| `react`, `react-dom` | MIT |
| `react-day-picker` | MIT |
| `react-i18next` | MIT |
| `react-resizable-panels` | MIT |
| `rtf.js` | MIT |
| `seek-bzip` | MIT |
| `sonner` | MIT |
| `sql.js` | MIT |
| `tailwind-merge` | MIT |
| `tailwindcss` | MIT |
| `utif` | MIT |
| `xlsx` | Apache-2.0 |
| `xz-decompress` | MIT |
| `yaml` | ISC |
| `zustand` | MIT |

### Rust

| Crate | License |
|-------|---------|
| `argon2` | MIT OR Apache-2.0 |
| `async-imap` | MIT OR Apache-2.0 |
| `async-native-tls` | MIT OR Apache-2.0 |
| `async-trait` | MIT OR Apache-2.0 |
| `base64` | MIT OR Apache-2.0 |
| `blake3` | CC0-1.0 OR Apache-2.0 OR Apache-2.0 WITH LLVM-exception |
| `bytes` | MIT |
| `chacha20poly1305` | Apache-2.0 OR MIT |
| `chrono` | MIT OR Apache-2.0 |
| `clap` | MIT OR Apache-2.0 |
| `clash-prism-extension` | Apache-2.0 |
| `dirs` | MIT OR Apache-2.0 |
| `encoding_rs` | (Apache-2.0 OR MIT) AND BSD-3-Clause |
| `font-kit` | MIT OR Apache-2.0 |
| `flate2` | MIT OR Apache-2.0 |
| `fontdb` | MIT |
| `fs2` | MIT OR Apache-2.0 |
| `futures-util` | MIT OR Apache-2.0 |
| `getrandom` | MIT OR Apache-2.0 |
| `git2` | MIT OR Apache-2.0 |
| `hex` | MIT OR Apache-2.0 |
| `indexmap` | Apache-2.0 OR MIT |
| `keyring` | MIT OR Apache-2.0 |
| `lettre` | MIT |
| `log` | MIT OR Apache-2.0 |
| `mailparse` | 0BSD |
| `mime_guess` | MIT |
| `notify-debouncer-mini` | MIT OR Apache-2.0 |
| `once_cell` | MIT OR Apache-2.0 |
| `png` | MIT OR Apache-2.0 |
| `portable-pty` | MIT |
| `quick-xml` | MIT |
| `rand` | MIT OR Apache-2.0 |
| `regex` | MIT OR Apache-2.0 |
| `reqwest` | MIT OR Apache-2.0 |
| `ring` | Apache-2.0 AND ISC |
| `rusqlite` | MIT |
| `russh` | Apache-2.0 |
| `russh-sftp` | Apache-2.0 |
| `serde`, `serde_json` | MIT OR Apache-2.0 |
| `serde_yaml_ng` | MIT |
| `serde_yml` | MIT OR Apache-2.0 |
| `sha2` | MIT OR Apache-2.0 |
| `similar` | Apache-2.0 |
| `sqlx` | MIT OR Apache-2.0 |
| `tauri` | Apache-2.0 OR MIT |
| `tauri-plugin-dialog` | Apache-2.0 OR MIT |
| `tauri-plugin-global-shortcut` | Apache-2.0 OR MIT |
| `tauri-plugin-opener` | Apache-2.0 OR MIT |
| `tauri-plugin-process` | Apache-2.0 OR MIT |
| `tauri-plugin-single-instance` | Apache-2.0 OR MIT |
| `tauri-plugin-updater` | Apache-2.0 OR MIT |
| `tauri-plugin-window-state` | Apache-2.0 OR MIT |
| `tempfile` | MIT OR Apache-2.0 |
| `thiserror` | MIT OR Apache-2.0 |
| `tokio` | MIT |
| `tokio-util` | MIT |
| `toml` | MIT OR Apache-2.0 |
| `toml_edit` | MIT OR Apache-2.0 |
| `url` | MIT OR Apache-2.0 |
| `uuid` | Apache-2.0 OR MIT |
| `walkdir` | Unlicense OR MIT |
| `webview2-com` | MIT |
| `which` | MIT |
| `windows` | MIT OR Apache-2.0 |
| `windows-core` | MIT OR Apache-2.0 |
| `windows-sys` | MIT OR Apache-2.0 |
| `winreg` | MIT |
| `zeroize` | Apache-2.0 OR MIT |
| `zip` | MIT |

`tauri-build` is a build-time dependency and is not redistributed.

### Transitive dependencies worth calling out

The lockfiles resolve roughly 500 JavaScript and 850 Rust packages. Almost all
are MIT, Apache-2.0, BSD, ISC or a compatible combination of those. The
exceptions are:

| Package | License | Pulled in by | Note |
|---------|---------|--------------|------|
| `elkjs` | EPL-2.0 | `mermaid` | **Not redistributed.** `vite.config.ts` aliases the package to `src/lib/elk-stub.ts` because EPL-2.0 is not on the porting gate's allowed list. A diagram that explicitly asks for an ELK layout reports that the layout is unavailable; every other mermaid layout uses dagre. |
| `lightningcss`, `lightningcss-win32-x64-msvc` | MPL-2.0 | `@tailwindcss/vite`, `vite` | Build-time only; not redistributed in the application. |
| `buffers` | none stated | `exceljs` → `unzipper` → `binary` | **Not redistributed.** Vite resolves ExcelJS's `browser` entry (`dist/exceljs.min.js`), which uses JSZip and contains no `unzipper`, `binary` or `buffers` code. |

MPL-2.0 is a file-level copyleft and is compatible with AGPL-3.0-only; the
MPL-2.0 components above are build tooling and are not redistributed. The
Apache-2.0 text is reproduced in
[licenses/Apache-2.0.txt](./licenses/Apache-2.0.txt).

The MIT, BSD, ISC, Apache-2.0, MPL-2.0 and LGPL components are compatible with
AGPL-3.0-only: the combined work is distributed under AGPL-3.0-only, while each
library keeps its own terms. `7z-wasm` is covered separately by the notice in
§3, which must accompany distribution.

---

## 3. 7-Zip notice

`7z-wasm` (`https://github.com/use-strict/7z-wasm`) embeds 7-Zip. Its license
requires this notice to accompany distribution:

> 7-Zip Copyright (C) 1999-2015 Igor Pavlov.
>
> Licenses for files are:
>
> 1. `7zz.*.js`, `7zz.wasm`: GNU LGPL + unRAR restriction
> 2. All other files: GNU LGPL
>
> The GNU LGPL + unRAR restriction means that you must follow both GNU LGPL
> rules and unRAR restriction rules.

The unRAR restriction states that the source may be used to handle RAR archives
without limitation, but **may not be used to develop a RAR-compatible
archiver**; neither the RAR archiver nor unRAR may be used to re-create the RAR
compression algorithm.

The 7-Zip notice and the unRAR restriction are reproduced in:

- [licenses/7z-wasm-License.txt](./licenses/7z-wasm-License.txt)
- [licenses/7z-wasm-unRarLicense.txt](./licenses/7z-wasm-unRarLicense.txt)

The GNU Lesser General Public License it refers to is reproduced in
[licenses/LGPL-2.1.txt](./licenses/LGPL-2.1.txt).

`node-unrar-js` is MIT-licensed and carries no separate unRAR restriction.

---

## 4. Reporting an omission

If you believe a work has been redistributed without the notice it requires,
open an issue at https://github.com/Anfioo/WingHarness/issues — see
[CONTRIBUTING.md](./CONTRIBUTING.md).
