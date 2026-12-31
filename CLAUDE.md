# WingHarness

A Tauri v2 desktop template. The shell, the native plumbing and one worked
example of each platform feature are done; what the app is *for* is yours to add.

## Architecture

- **Frontend**: React 19 + TypeScript + Vite 7 + Tailwind CSS v4 + shadcn/ui
- **Backend**: Tauri v2 (Rust)
- **Build**: pnpm + Vite + Cargo

## Module Index

| Module | Path | Tech Stack | Responsibility | Guide |
|--------|------|------------|----------------|-------|
| Frontend | `src/` | TypeScript/React | Routing, windows, i18n, editor, viewers | [src/CLAUDE.md](./src/CLAUDE.md) |
| Backend | `src-tauri/` | Rust | Commands, config, tray, theme fonts | [src-tauri/CLAUDE.md](./src-tauri/CLAUDE.md) |
| Download <!-- moin --> | `src-tauri/moin-core/`, `src/pages/moin/`, `extension/` | Rust/React/JavaScript | HTTP downloads, queue, categories, aria2 and browser capture | [MOIN.md](./docs/features/MOIN.md) |
| Mail <!-- one-mail --> | `src-tauri/one-mail-core/`, `src/pages/one-mail/` | Rust/React | IMAP/SMTP accounts, sync, conversations, sanitized reading, compose and outbox | [ONE_MAIL.md](./docs/features/ONE_MAIL.md) |
| Task manager <!-- argus --> | `src-tauri/argus-core/`, `src-tauri/argus-service/`, `src/pages/task-manager/` | Rust/React | Process sampling and actions, performance charts, optional privileged service | [TASK_MANAGER.md](./docs/features/TASK_MANAGER.md) |
| Environment <!-- mise --> | `src-tauri/mise-core/`, `src/pages/mise/` | Rust/React | mise runtime probing, tools, project coverage and config editing | [MISE.md](./docs/features/MISE.md) |
| Archive <!-- nest-unzip --> | `src-tauri/archive-core/`, `src/pages/archive/`, `src/components/archive/`, `src-tauri/windows/installer-hooks.nsh` | Rust/React | Extraction queue, six compression formats, Explorer context menu and open-with integration | [ARCHIVE.md](./docs/features/ARCHIVE.md) |
| Backup <!-- backup --> | `src-tauri/backup-core/`, `src-tauri/src/commands/backup/`, `src/pages/backup/`, `src/components/backup/` | Rust/React | Encrypted `.whz` create and restore, scheduled restore mode, path rewriting, external checklist and project database workspaces | [BACKUP.md](./docs/features/BACKUP.md) |
| Vault <!-- vault --> | `src-tauri/vault-core/`, `src-tauri/src/commands/vault.rs`, `src/pages/vault/`, `src/components/vault/` | Rust/React | Encrypted credential vault for servers, mail, database and FRP, with unlock, lock, remember, reveal and first migration | [VAULT.md](./docs/features/VAULT.md) |
| Autostart <!-- autostart --> | `src-tauri/src/autostart/`, `src-tauri/src/commands/autostart.rs`, `src/windows/settings/autostart-section.tsx`, `src/components/autostart/` | Rust/React | Login registration, elevation and the modules that start with the app | [AUTOSTART.md](./docs/features/AUTOSTART.md) |
| Keyboard statistics <!-- keyboard-view --> | `src-tauri/keyboard-view-core/`, `src/pages/keyboard-view/`, `src/components/keyboard-view/` | Rust/React | Global keyboard and mouse counters (off by default), keycap heatmap, Top 10, single-key detail and trend chart across four periods | [KEYBOARD_VIEW.md](./docs/features/KEYBOARD_VIEW.md) |
| Documentation | `docs/` | Markdown | Cross-cutting guides at the root; one guide per feature under `docs/features/` | — |

Both module guides are loaded automatically when working inside those
directories; they hold the per-module conventions. This file holds the ones that
span both.

## Development

### Prerequisites

- Node.js >= 18
- pnpm >= 9
- Rust >= 1.70

### Commands

```bash
pnpm install        # Install dependencies
pnpm tauri dev      # Dev server (:11421) + the app
pnpm tauri build    # Production bundle
pnpm check          # prettier --check + eslint + tsc + vite build
pnpm format         # Format code
```

## Coding Standards

### Git Commits

- **Commit messages MUST be in Chinese**, following Conventional Commits (e.g. `fix(devtools): 补齐 devtoolsStatus 与 DevToolsStatus 导出`)
- **Never add Claude/AI attribution lines** (no `Co-Authored-By`, no `Generated with Claude Code`, no similar trailers) to commit messages or PR descriptions
- Only commit when the user asks; commit on the current branch unless they specify otherwise

### TypeScript/React

- TypeScript strict mode
- Function components with Hooks
- Path alias: `@/` maps to `src/`
- Format with Prettier; do not reformat a file you did not otherwise change
- **Comments, console logs and error strings MUST be in English only**

### Rust

- Follow Rust naming conventions
- `#[tauri::command]` for Tauri commands
- **Comments, console logs and error strings MUST be in English only**

### Styling

- Tailwind CSS v4
- shadcn/ui component system
- CSS variables for theming (light/dark mode)

### Code Quality Rules

1. **Language**: all comments, console logs and error messages in English
2. **Cleanliness**: remove code you replace — no commented-out leftovers
3. **Simplicity**: KISS; no abstraction before the second caller

## Key Conventions

### Adding a page or a window

A page needs an entry in `pageMap`, a row in `appRoutes`, and its strings in both
locale files. A window additionally needs `standalonePaths`, a window record in
`src-tauri/tauri.conf.json`, and its label in `capabilities/default.json`.
[src/CLAUDE.md](./src/CLAUDE.md) has the step-by-step.

### Adding a Tauri command

A command must be named in four hand-maintained lists, not one — `invoke.rs`,
`build.rs`, `capabilities/default.json` and `permissions/autogenerated/*.toml`.
`build.rs` fails the build when the first two disagree.
[src-tauri/CLAUDE.md](./src-tauri/CLAUDE.md) has the details.

### Persisted data

Anything the app writes at runtime goes under `config::dir()` (the configurable
data directory). Never the config directory root, never `localStorage`. The one
deliberate exception is the project page's database workspace, which belongs to
the project: `<project root>/.wh/db`. Its passwords still live in the data
directory — see [docs/features/DATABASE.md](./docs/features/DATABASE.md).

### Internationalization

- The interface ships in twelve languages (`src/i18n/languages.ts`); every
  language lives in its own folder under `src/i18n/locales/<code>/` and must
  stay structurally identical (same files, same keys, no blank text)
- English is the fallback bundled eagerly; other languages load on demand
- No key without a caller — a string nobody translates is a string to delete
- Never hardcode user-facing copy in a component; see [docs/I18N.md](./docs/I18N.md)

### Documentation

Two kinds of guide, and every one is written twice:

- **Cross-cutting guides** stay at the root of `docs/` — `AUTO_UPDATE.md`,
  `GLOBAL_SHORTCUT.md`, `I18N.md`, `UPSTREAM_PROJECTS.md`.
- **Feature guides** live in `docs/features/`, one per feature and named after
  it (`GIT.md`, `FILE_PREVIEW.md`, …).

`X.md` and `X.zh-CN.md` must stay key-for-key in step, and both must appear in
the tables in [README.md](./README.md) and [README.zh-CN.md](./README.zh-CN.md).
A guide is added in the same change as the feature.

A feature guide is never named `CLAUDE.md`: Claude Code loads any `CLAUDE.md` in
a directory it works in as instructions, so the guide would be read as rules
instead of description. The Claude pages' guide is therefore `CLAUDE_CODE.md`.

### Licensing and upstream code

WingHarness is AGPL-3.0-only. Any code carried over from another project must
pass the licence gate in [docs/UPSTREAM_PROJECTS.md](./docs/UPSTREAM_PROJECTS.md)
before it is copied: AGPL-3.0, GPL-3.0, MIT, BSD, ISC, Apache-2.0, MPL and LGPL
are allowed; unlicensed projects and EPL-2.0 without a secondary-licence grant
are not. A ported file keeps an attribution header, a whole subsystem gets an
`UPSTREAM.md`, and the notices in
[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) and the porting record are
updated in the same change.

## Available Guides

Cross-cutting:

- [AUTO_UPDATE.md](./docs/AUTO_UPDATE.md) — Tauri auto-update configuration and the GitHub Actions release flow
- [GLOBAL_SHORTCUT.md](./docs/GLOBAL_SHORTCUT.md) — registering shortcuts with the OS
- [I18N.md](./docs/I18N.md) — i18next configuration and adding a language
- [UPSTREAM_PROJECTS.md](./docs/UPSTREAM_PROJECTS.md) — every upstream project, its licence and the porting record
- [CONTRIBUTING.md](./CONTRIBUTING.md) — development setup, commit format, contribution licensing

Features — one per directory under `docs/features/`, each with a `.zh-CN.md`:

- [AI_CONFIG.md](./docs/features/AI_CONFIG.md) — the AI config placeholder page and the isolated engine crate
- [API_CLIENT.md](./docs/features/API_CLIENT.md) — REST client driven by an OpenAPI or Swagger document
- [ARCHIVE.md](./docs/features/ARCHIVE.md) — the archive page, its queue, extraction and compression rules, and the Explorer context menu and open-with integration
- [AUTOSTART.md](./docs/features/AUTOSTART.md) — login registration, the administrator task and the modules that start with the app
- [BACKUP.md](./docs/features/BACKUP.md) — encrypted `.whz` backups, three tiers, scheduled restore, path rewriting and project database workspaces
- [CC_SWITCH.md](./docs/features/CC_SWITCH.md) — provider management for the AI coding CLIs
- [CLAUDE_CODE.md](./docs/features/CLAUDE_CODE.md) — the Claude chat, history and workflow pages
- [CODEG.md](./docs/features/CODEG.md) — Codeg embedded as a native child webview, with the server the app owns and the release archive it installs
- [DATABASE.md](./docs/features/DATABASE.md) — data sources, their tabbed windows, the SQL console, table data and object management
- [FILE_PREVIEW.md](./docs/features/FILE_PREVIEW.md) — the viewer subsystem and how to add a format
- [FRP.md](./docs/features/FRP.md) — the FRP console, `frpc` processes and generated configs
- [GIT.md](./docs/features/GIT.md) — the local Git client
- [KEYBOARD_VIEW.md](./docs/features/KEYBOARD_VIEW.md) — keyboard and mouse statistics: collection switches, data files, four periods, keycap heatmap and trend chart
- [MCP_HUB.md](./docs/features/MCP_HUB.md) — the local MCP gateway
- [MCP_SERVERS.md](./docs/features/MCP_SERVERS.md) — the built-in `servers` MCP tools and AI terminal
- [MD_EDITOR.md](./docs/features/MD_EDITOR.md) — the multi-tab Markdown editor
- [MEMORY.md](./docs/features/MEMORY.md) — the title bar's memory figure and its working-set cleanup
- [MISE.md](./docs/features/MISE.md) — the mise runtime, tools, project coverage and configuration editing
- [NOTES.md](./docs/features/NOTES.md) — Markdown notes in the data directory
- [ONE_MAIL.md](./docs/features/ONE_MAIL.md) — IMAP/SMTP accounts, sync, person-centric conversations, sanitized reading, compose and the outbox
- [PLUGINS.md](./docs/features/PLUGINS.md) — the plugin format and its generated settings UI
- [PROJECT.md](./docs/features/PROJECT.md) — the project file explorer and editor
- [RUNTIME.md](./docs/features/RUNTIME.md) — download and install the mihomo and frpc runtimes
- [SCOOP.md](./docs/features/SCOOP.md) — install Scoop, its two folders and links, environment variables, proxy, apps and buckets
- [SERVERS.md](./docs/features/SERVERS.md) — the SSH / SFTP server manager
- [SVN.md](./docs/features/SVN.md) — the Subversion workspace
- [SYSTOOLS.md](./docs/features/SYSTOOLS.md) — the Windows maintenance console
- [TASK_MANAGER.md](./docs/features/TASK_MANAGER.md) — processes in three views, the performance charts and the optional privileged service
- [TERMINAL.md](./docs/features/TERMINAL.md) — the pseudo-console page
- [THIRD_PARTY_LICENSES.md](./docs/features/THIRD_PARTY_LICENSES.md) — the About window's third-party licence dialog
- [TRAY_MENU.md](./docs/features/TRAY_MENU.md) — the tray popup, its apps' second-level menu and the Scoop tab that curates it
- [VAULT.md](./docs/features/VAULT.md) — the encrypted credential vault, its file format, locking and first migration
