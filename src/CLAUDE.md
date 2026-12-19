[Root](../CLAUDE.md) > **src**

# Frontend Module (src)

## Responsibilities

UI rendering, routing, interaction, styling, internationalization, and the two
webview-side subsystems that carry most of the frontend's weight: the codelet
editor and the file-preview viewers. Built with React 19 + TypeScript + Tailwind
CSS v4 + shadcn/ui.

## Entry Points

- **Entry**: `main.tsx` — `pageMap` maps a pathname to a lazily imported page;
  `standalonePaths` names the routes that are their own window and bring their
  own frame
- **Routing**: `lib/router.tsx` (`RouterProvider` + `useRouter()`)
- **Route table**: `lib/app-routes.ts` (`AppRouteId`, `appRoutes`)
- **Pages** (`pages/`): `project` (the picker at `/` and one window per project),
  `git-repo`, `svn-workspace`, `api-client`, `systools`, `servers`, `database`,
  `frp`, `md-editor`, `local-terminal`, `notes`, `file-preview`,
  `preview-window` (the hidden standalone preview window), `ai-config`,
  `claude-chat`, the Claude history and workflow pages, `cc-switch`,
  `mcp-hub`, `clash`, `plugins`, `private-registry`, `moin` (HTTP/HTTPS
  downloads, categories and settings at `/moin`), `one-mail` (IMAP/SMTP mail,
  conversations, compose and outbox at `/one-mail`), `scoop` (install, apps,
  buckets and the tray menu settings at `/scoop`), `task-manager` (the process
  table, performance charts and the optional privileged service at
  `/task-manager`), `archive` (the extraction and compression queue at
  `/archive`), `vault` (the standalone credential vault window at
  `/vault-window`), `backup` (the standalone backup and restore window at
  `/backup-window`, which also serves as the restore-mode window)
- **Windows** (`windows/`): `about`, `settings`, `tray-menu`, `update`
- **Chrome** (`components/`): `app-shell.tsx` (sidebar + header, shared by every
  main-window page), `app-sidebar.tsx`, `window-frame.tsx`, `title-bar.tsx`,
  `main-title-bar.tsx`
- **Build Tool**: Vite 7, dev port 11421

## Routing

`pageMap` holds every route: sidebar pages, window pages and the small utility
windows. Window routes are also listed in `standalonePaths` and render their own
frame instead of the shared `AppShell`.

- In-app links go through `router.navigate()`, never a bare `<a href>` — a plain
  anchor reloads the whole document, while the router keeps the shell (sidebar,
  shortcut registration, updater) mounted and swaps only the page.
- A page still renders `<AppShell>` around its own content. That inner one is a
  no-op by design: otherwise it would draw a second frame and remount the sidebar
  on every navigation, which is the reload the router exists to avoid.
- `main` keys its scroller on the URL, so a new page starts at the top instead of
  at the previous page's scroll offset.

### Adding a page

1. `src/pages/<name>/index.tsx` — the default export, wrapped in `<AppShell>`
2. Add the lazy entry to `pageMap` in `src/main.tsx`
3. Add a row to `appRoutes` in `src/lib/app-routes.ts` (id, path, icon, and the
   `title` / `navLabel` / `description` / `scope` / `items` strings), then put
   those strings under `sidebarNav.routes.<id>` in both locale files

### Adding a window

As above, plus:

1. List the route in `standalonePaths` (`src/main.tsx`)
2. Add a window record to `app.windows` in `src-tauri/tauri.conf.json`
3. Add its label to `windows` in `src-tauri/capabilities/default.json`, or every
   command call from it is refused by the ACL

## Commands

`commands/` holds typed wrappers over the Tauri commands. There is one module per
domain under `commands/services/`, and `commands/index.ts` re-exports their
functions and types — it is the only thing components import:

| Domain          | What it covers                                                                                                                                                                                                                                                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `archive`       | the seventeen `archive_*` commands: tool status, settings, the task snapshot and log ring, enqueue, start, cancel, remove, clear, the Explorer integration switch and one-click association, and the launch drain                                                                                                                                                                    |
| `autostart`     | the seven `autostart_*` commands and their DTOs: startup settings, system registration status, repair, the test run, the elevation restart and the admin check                                                                                                                                                                                                                       |
| `config`        | the config file and the data directory — no project                                                                                                                                                                                                                                                                                                                                  |
| `database`      | data sources, connections, transactions, multi-statement queries, query files and persisted window tabs, execution plans, table paging and row editing, DDL, completion and history. Ids prefixed `whp-` route to the project-scoped engine, the list / query-file / settings commands take an optional `scope`, and every project-reaching command sends the caller's active `root` |
| `devtools`      | opening the webview inspector                                                                                                                                                                                                                                                                                                                                                        |
| `file-preview`  | metadata and raw bytes for the preview page, read from the `root` the caller passes                                                                                                                                                                                                                                                                                                  |
| `fonts`         | enumerating installed font families                                                                                                                                                                                                                                                                                                                                                  |
| `local-shell`   | the terminal's pseudo-console, and its font list                                                                                                                                                                                                                                                                                                                                     |
| `memory`        | the title bar's process-tree memory figure and its working-set cleanup                                                                                                                                                                                                                                                                                                               |
| `moin`          | 29 commands for HTTP downloads, queue actions, categories, settings, aria2 detection and extension RPC                                                                                                                                                                                                                                                                               |
| `notes`         | the Markdown store                                                                                                                                                                                                                                                                                                                                                                   |
| `one-mail`      | 32 commands for accounts and folders, conversation and message reading, sync, compose / outbox and settings                                                                                                                                                                                                                                                                          |
| `project-fs`    | the confined project file tree and its read/write/delete, rooted at the `root` the caller passes                                                                                                                                                                                                                                                                                     |
| `space-preview` | the space preview engine's `sp_*` commands: file inspection and ranged reads, text write-back, preferences, the standalone window, system icons and the Windows space agent                                                                                                                                                                                                          |
| `task-manager`  | the twenty-nine `argus_*` commands: the snapshot channel, process details and actions, settings and background monitoring, favorite ports, startup items, the optional privileged service, the services list and control, connections and recorded history                                                                                                                           |
| `projects`      | the recent-project list, the active project, and remember / forget / set-active                                                                                                                                                                                                                                                                                                      |
| `theme`         | the CSS for a theme preset's web fonts                                                                                                                                                                                                                                                                                                                                               |
| `tray`          | quitting, expanding the tray popup for a flyout, updating the tray menu labels, and the apps behind the tray's second-level menu                                                                                                                                                                                                                                                     |
| `updater`       | update download and install                                                                                                                                                                                                                                                                                                                                                          |

```typescript
import { getConfig, projectTree } from "@/commands";
```

**The active project is per webview.** `commands/project-context.ts` holds it in
a module variable — each window has its own JavaScript context, so two project
windows never share one. A project window sets it when it mounts, and a page
with a `ProjectPicker` sets it when the user chooses; the wrappers for
`project-fs`, `file-preview` and `database` read it. Never call a
project command from a page that has no root in play.

## Layout

- `lib/` — `router.tsx`, `app-routes.ts`, `shortcut.ts`, `window.ts`,
  `window-label.ts`, the per-feature window helpers (`project-windows.ts`,
  `git-windows.ts`, `svn-windows.ts`, `database-windows.ts`), `updater.ts`,
  `utils.ts`, plus the `editor/`, `preview/`, `space-preview/`, `fonts/`,
  `terminal/` and `theme/` subsystems
- `features/` — one directory per feature that is larger than one page's own
  components: `api-client/`, `database/project/` (the project page's database
  panel, its store, tabs and results dock), `git/` (the project page's Git
  views), `md-editor/`, `svn-workspace/`
- `hooks/` — `use-app-translation` (use this one, not `useTranslation`
  directly: it also listens for the cross-window language change event),
  `use-config-draft`, `use-maximized`, `use-mobile`,
  `use-updater`, and the "_show home_" listeners (`use-project-home`,
  `use-git-home`, `use-svn-home`)
- `components/ui/` — shadcn/ui primitives; leave these as generated
- `i18n/index.ts` — i18next configuration

## Path Alias

```typescript
// Configured in tsconfig.json; "@/*" maps to "./src/*"
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
```

## Internationalization

```typescript
import { useAppTranslation } from "@/hooks/use-app-translation";

function MyComponent() {
  const { t } = useAppTranslation();

  return <h1>{t("app.title")}</h1>;
}
```

- **Languages**: twelve, listed in `src/i18n/languages.ts` — `zh-CN`, `zh-TW`,
  `en`, `ja`, `ko`, `fr`, `de`, `es`, `ru`, `ar` (RTL), `pt`, `it`
- **Files**: `i18n/locales/<code>/{app,sidebar-nav,<module>}.json` — every
  language folder must stay structurally identical to `en/`, and no key may
  exist without a caller; `i18n/locales.test.ts` enforces the structure
- **Route strings** are the `title`, `navLabel`, `description`, `scope` and
  `items` fields under `sidebarNav.routes.<id>` in each language's
  `sidebar-nav.json`. The sidebar and the header localize the same `appRoutes`
  row at render time, so the two can never disagree
- **Switching languages** goes through `changeAppLanguage()` in
  `src/lib/app-language.ts`; `useAppTranslation()` listens for the
  `language-changed` event so every window follows
- See [docs/I18N.md](../docs/I18N.md)

## Toast Notifications

sonner, via shadcn/ui. Import the function, not a component:

```typescript
import { toast } from "sonner";

toast.success(t("settings.shortcut.setSuccess", { shortcut: "Ctrl+Shift+A" }));
toast.error(message);
```

`<Toaster />` (`@/components/ui/sonner`) is already mounted by the shell. Toasts
follow the theme and auto-dismiss after 4s.

## Styling

- Tailwind CSS v4 with CSS variables for theming; `components.json` configures
  shadcn/ui
- Add a primitive with `pnpm dlx shadcn@latest add <component>` rather than
  hand-writing one

## Tauri API Usage

```typescript
import { invoke } from "@tauri-apps/api/core";

const result = await invoke("project_tree", { path: "/", depth: 1 });
```

Prefer the typed wrapper in `@/commands` over a raw `invoke` — it carries the
argument and return types, and it is the only place that spells a command name.

## Code Quality

```bash
pnpm format        # Format code
pnpm format:check  # Check formatting
pnpm lint          # ESLint
pnpm check         # All of the above plus tsc and vite build
```
