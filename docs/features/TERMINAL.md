# Local Terminal

The **终端** (Terminal) page is a real pseudo-console in the webview. It sits in
the sidebar under **高级生态** (Ecosystem), and it is the only place in the app
that gives you a raw shell — the Git repository window has its own terminal for
running commands next to a diff, but this page is the standalone one.

The terminal uses xterm in the frontend and `portable-pty` in Rust. Windows
builds include [Microsoft ConPTY](../../src-tauri/resources/conpty/UPSTREAM.md).
No shell integration is installed — the prompt is the shell's own.

## How it works

```
TerminalTab ── invoke ──▶ local_shell_start { cols, rows, commandLine?, cwd? } ──▶ "local-1"
   xterm onData   ──▶ local_shell_write { sessionId, text }        (UTF-8, not base64)
   xterm onResize ──▶ local_shell_resize { sessionId, cols, rows }

event "local-shell-output" { sessionId, data: base64 } ──▶ xterm.write(bytes)
event "local-shell-exit"   { sessionId, code: number | null }

tab closed / page unmounts ──▶ local_shell_kill { sessionId }
```

- **Sessions** live in a `OnceLock<Mutex<HashMap<String, PtySession>>>` in the
  Rust process. Ids are `local-<n>` from an `AtomicU64`, so they are stable
  within a run and meaningless across runs.
- **Spawn** opens a pty with `NativePtySystem::openpty` at the size the xterm
  grid reports. On Windows `portable-pty` uses ConPTY. Without `commandLine` the
  shell is `COMSPEC` or `cmd.exe` on Windows and `$SHELL` or `/bin/sh` elsewhere,
  started with **no arguments and no working-directory override**. On Windows,
  local shells get `TERM=xterm-256color`, `COLORTERM=truecolor`,
  `TERM_PROGRAM=WingHarness` and `TERM_PROGRAM_VERSION` set to the app version.
  An inherited `WT_SESSION` is removed so tools can probe the actual terminal;
  explicit `env` overrides still win. With `commandLine` the line is parsed
  with the Windows `CommandLineToArgvW` rules
  and the program is spawned directly, without a shell. With `command` it runs
  that line through the shell and exits (the Scoop installer uses this).
- **Working directory**: a non-empty `cwd` sets the child's directory. On Windows
  `%NAME%` placeholders are expanded from the process environment; unknown or
  malformed placeholders are left unchanged, and other platforms take the value
  literally.
- **Output** is read in 8 KiB chunks by one thread per session, and each read
  becomes one `local-shell-output` event with standard (unpadded) base64.
  There is no coalescing, no acknowledgement and no backpressure: a command that
  prints a lot produces a lot of events. A transient read error is retried after
  10 ms; only 100 consecutive errors or a clean EOF stop the pump.
- **Exit** is emitted after `child.wait()`, so `code` is the real exit status.
  Output can arrive after the last `local-shell-output` and before
  `local-shell-exit`; the tab treats exit as final.
- **Kill** removes the session, kills the child and reaps it. Closing a tab and
  navigating away both go through it, so no shell outlives its tab.
- **Inline images** are drawn by `@xterm/addon-image` (Sixel, iTerm2 and Kitty
  graphics), loaded by `XtermHost` and the Git terminal. The addon answers the
  terminal capability probes programs such as yazi send, and both terminals
  enable `allowProposedApi` because it drives xterm's internal parser.

## The page

Tabs across the top, one terminal per tab. A tab is `tab-<timestamp>-<seq>` and
exists only in memory. All panes stay mounted and hidden rather than being
unmounted, because an xterm instance cannot survive a remount with its buffer
intact — the cost is that a hidden pane has zero size, which the xterm host
tolerates by ignoring resize observations while `clientWidth` or `clientHeight`
is zero.

A boot generation counter guards against a superseded mount starting a second
shell, which also covers React's development-mode double mount.

`XtermHost` guards `FitAddon.fit()` while the page is hidden (a minimized window
or an off-screen cached page) and its container measures zero. Fitting a zero
size clamps xterm to a 2x1 grid; ConPTY truncates the active prompt line on that
shrink, and restoring the grid cannot recover the lost characters. When the page
becomes visible again, the host re-fits to the real container size.

The tab strip has a `+` button and a `▾` menu:

- The first tab opened on the page is always the default shell.
- `+` (and the empty-state and exited-banner buttons) open a tab with the
  profile named by `defaultProfileId`, or the default shell when none is set.
- `▾` lists **Default terminal**, the visible profiles (not `hidden`), and
  **Manage profiles…**, which opens Settings → Terminal.
- A tab remembers its profile id. If that profile is deleted, the tab keeps
  running and its chrome and appearance fall back to the default shell; new tabs
  started from `+` fall back to the default shell as well.
- Profile changes to the command line or starting directory apply to new tabs
  (and to a retry); appearance fields and the colour scheme apply live to open
  tabs. Changing a profile never restarts a running shell.
- Each tab shows the profile icon, the tab label (`tabTitle`, else `name`, else
  `Terminal N`) and, for the active tab, an underline in `tabColor` when set.
- A failure (empty command line, missing executable, bad directory) stays in the
  tab with its error text and a Retry button that respawns in place.

## Commands and events

| Command                   | Parameters                                                 | Returns                       |
| ------------------------- | ---------------------------------------------------------- | ----------------------------- |
| `local_shell_start`       | `cols`, `rows`, `command?`, `cwd?`, `env?`, `commandLine?` | session id                    |
| `local_shell_write`       | `sessionId`, `data` (UTF-8 text)                           | —                             |
| `local_shell_resize`      | `sessionId`, `cols`, `rows`                                | —                             |
| `local_shell_kill`        | `sessionId`                                                | —                             |
| `local_shell_list_fonts`  | —                                                          | installed family names        |
| `terminal_get_settings`   | —                                                          | `TerminalSettings`            |
| `terminal_save_settings`  | `settings`                                                 | normalized `TerminalSettings` |
| `terminal_save_profile`   | `profile`                                                  | normalized `TerminalSettings` |
| `terminal_default_icon`   | —                                                          | Windows Terminal logo path or `null` |
| `terminal_icon_data`      | `path` (file or `ms-appx` icon URI)                        | `data:` URL                   |
| `terminal_windows_import` | —                                                          | `{ source, profiles }`        |

| Event                       | Payload                                         |
| --------------------------- | ----------------------------------------------- |
| `local-shell-output`        | `{ sessionId, data }`, base64                   |
| `local-shell-exit`          | `{ sessionId, code }`, `code` null if unknown   |
| `terminal-settings-changed` | none; listeners re-read `terminal_get_settings` |

`terminal_save_settings` normalizes the settings, writes them atomically and
emits `terminal-settings-changed`. `terminal_save_profile` loads the stored
settings, replaces the profile with the same id (an unknown id fails with
`profile not found`) and saves, so the profile editor window cannot overwrite an
appearance edit made in the Settings window. The terminal page, SSH windows, the
Git terminal, the Settings window and the profile editor window all listen and
reload; the Settings window re-applies a pending debounced appearance edit on
top of the reloaded profiles.

`local_shell_list_fonts` feeds the Settings font picker through `font-kit`, so
the terminal and the editor offer the same font list.

## Preferences

Global appearance and profiles share one file,
`config::dir()/terminal/terminal.json`. Writes go through `.tmp` → `sync_all` →
rename. A file that cannot be parsed is moved aside to
`terminal.json.bak-<unix seconds>` and replaced by the defaults; a UTF-8 BOM is
tolerated and missing fields fall back one by one. The Settings → **终端** page
edits the global appearance, the profile list and profile deletions; every
change is debounced 400 ms and appearance and profiles share one save queue so a
pending write of one can never overwrite the other. Individual profiles are
edited in their own window (see **Profile editor window**). Reset restores the
appearance defaults but keeps the profiles.

The file has three top-level keys: `appearance`, `profiles` and
`defaultProfileId`.

| `appearance` key       | Default     | Range / rule                                                                                   |
| ---------------------- | ----------- | ---------------------------------------------------------------------------------------------- |
| `fontFamily`           | `Consolas`  | trimmed; blank falls back to the default                                                       |
| `fallbackFontFamily`   | `""` (none) | trimmed; `""` means no explicit fallback                                                       |
| `fontSize`             | 14          | 6–72                                                                                           |
| `lineHeight`           | 1           | 1–3, applied as xterm `lineHeight` (never below 1)                                             |
| `columnWidth`          | 1           | 0.5–2, applied as xterm `letterSpacing` = `(columnWidth - 1) * fontSize * 0.6`, rounded to 0.1 |
| `fontWeight`           | 400         | 100–900, rounded to the nearest hundred                                                        |
| `fontWeightBold`       | 700         | 100–900, rounded to the nearest hundred; the UI sets both weights to the same value            |
| `tabStopWidth`         | 4           | 1–16, integer                                                                                  |
| `autoWrap`             | on          | applied with DECAWM (`CSI ?7h` / `CSI ?7l`)                                                    |
| `highlightCurrentLine` | on          | paints a band behind the cursor row                                                            |

`profiles` is a list of at most 64 profiles; normalization trims every string,
fills an empty `id` with `profile-<index + 1>`, drops later profiles with a
duplicate id, lowercases `colorScheme`, keeps `tabColor` only when it is
`#rrggbb` (normalized to lowercase), and drops an optional appearance value that
is blank, non-finite or out of range (so it inherits the global value).
`defaultProfileId` is trimmed and cleared when it no longer names an existing
profile. An empty `name` is kept on load — the editor shows the inline required
message.

Each profile has these fields:

| Profile field                                                                                               | Meaning                                                                          |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `id`, `name`                                                                                                | identity and display name                                                        |
| `commandLine`                                                                                               | executable and arguments; empty starts the default shell                         |
| `startingDirectory`                                                                                         | working directory; empty inherits the app directory; `%NAME%` expands on Windows |
| `icon`                                                                                                      | emoji, short text, local image path or Windows Terminal `ms-appx` icon URI        |
| `tabTitle`                                                                                                  | replaces the profile name in the tab                                             |
| `tabColor`                                                                                                  | `#rrggbb` accent for the active tab underline                                    |
| `hidden`                                                                                                    | keeps the profile out of the `▾` menu (still usable as the default)              |
| `colorScheme`                                                                                               | built-in scheme id, or empty to follow the app theme                             |
| `fontFamily`, `fallbackFontFamily`, `fontSize`, `lineHeight`, `columnWidth`, `fontWeight`, `fontWeightBold` | optional overrides; `null`/blank inherits `appearance`                           |

### Profile editor window

Each row in the Settings profile list has an **Edit** button. It opens the
standalone `terminal-profile` window (`/terminal-profile-window?id=<profileId>`),
with a live read-only xterm preview on top and the profile form below. Opening
another profile while the window is up focuses it and sends the new id over the
`terminal-profile-focus` event. The preview applies the resolved appearance
(font stack, size, line height, cell width, weights), the selected colour scheme
or the app theme, and draws bold text plus both rows of the 16-colour palette.
Edits are saved through `terminal_save_profile` (debounced 400 ms; the window
flushes a pending edit when it closes). A deleted profile shows "This profile no
longer exists."; a save failure shows a toast and refreshes the state. **Add
profile** creates the profile and opens this window for it. The profile list
shows the effective colour-scheme swatch for each profile.

The legacy `local-terminal-prefs` localStorage key is migrated once on the
first load: its `fontFamily` (collapsed to the leading family when it was a CSS
stack), `fontSize`, `tabStopWidth`, `autoWrap` and `highlightCurrentLine` are
merged into `appearance` (clamped and rounded), the result is saved, and the key
is deleted only after the save succeeds — a failed save keeps the key for a
later retry. New appearance fields keep their defaults. The key is no longer
part of the backup UI-settings whitelist in `src/lib/backup-ui-settings.ts`, so
backups carry the data-directory file instead.

### Font stack

`terminalFontStack(primary, fallback)` builds the CSS font stack xterm uses,
in this order:

1. the primary family,
2. the explicit fallback family,
3. Nerd Font Mono families (`JetBrainsMono Nerd Font Mono`,
   `Symbols Nerd Font Mono`, `MesloLGS NF`, `Hack Nerd Font`,
   `FiraCode Nerd Font`),
4. common Latin monospace faces (`DejaVu Sans Mono`, `Liberation Mono`,
   `Noto Sans Mono`, `Cascadia Mono`, `Consolas`),
5. CJK faces (`Microsoft YaHei`, `PingFang SC`, `Noto Sans CJK SC`,
   `Noto Sans SC`, `Source Han Sans SC`),
6. the generic `monospace` keyword.

Empty values are skipped, surrounding quotes are stripped, names are compared
case-insensitively for deduplication, a user-supplied `monospace` is skipped in
favour of the trailing keyword, and each name is quoted with quotes, backslashes
and control characters escaped. The stack is explicit because xterm measures
cells on a canvas while WebView text uses implicit fallback, so missing glyphs
would otherwise shift columns or draw boxes. The same global appearance (font
stack, line height, cell width, weights) is applied to the SSH terminal and the
Git repository terminal; the Git terminal keeps its fixed 12 px size and has no
profiles. The Scoop run terminal keeps its own fixed size and only picks up the
default font stack through `XtermHost`.

### Profiles

- **Command line** expands `%NAME%` placeholders on Windows, then parses the
  result in Rust with the Windows `CommandLineToArgvW` rules: whitespace
  separates arguments, `"` toggles quoting, `2n` backslashes
  before a quote produce `n` backslashes and toggle quoting, `2n + 1` backslashes
  produce `n` backslashes plus a literal `"`, and an unclosed quote runs to the
  end of the line. A line with no program (blank or `""`) fails with
  `command line is empty`; the program is spawned directly without a shell.
- **Starting directory** is passed as `cwd`; `%NAME%` placeholders expand from
  the environment on Windows only.
- **Icons**: under the profile name, choose an image or a preset, or enter an
  emoji, short text, local path or `ms-appx:///ProfileIcons/…` PNG URI. The
  preview, settings list, new-tab menu and tabs show the same icon. **Automatic**
  clears the override and matches PowerShell, cmd and VS Developer shells by
  command or name, including older imports. The default shell uses the Windows
  Terminal app logo. A missing or invalid image shows a terminal glyph instead;
  the editor flags unreadable overrides. `terminal_icon_data` returns a `data:`
  URL for PNG, JPEG, GIF, WebP, BMP and ICO files up to 512 KiB. Windows resolves
  package icons through the current user's stable or preview registration and
  retries stale `ProfileIcons` paths after package updates.
- **Colour schemes** come from seven built-in schemes (Campbell, One Half Dark,
  One Half Light, Solarized Dark, Solarized Light, Tango Dark, Tango Light).
  Lookup ignores case; an empty or unknown id follows the app theme, and a fixed
  scheme is unaffected by light/dark switches. The scheme picker draws each
  option (including the app-theme entry) with a compact 16-colour swatch on its
  background, and the picker trigger shows the selected scheme's swatch.
- **Windows Terminal import** (`terminal_windows_import`) reads the fixed
  `LOCALAPPDATA` settings paths (packaged stable, packaged preview, unpackaged),
  strips `//` and `/* */` comments outside strings plus trailing commas, accepts
  either a `profiles` array or `profiles.list`, and skips entries with a blank
  name or the name `Defaults`. It maps `commandline`, `startingDirectory`,
  `icon`, `tabTitle`, `tabColor`, `hidden`, `colorScheme` (built-in names map to
  their ids, anything else becomes empty) and `font.face` / `font.size` /
  `font.weight` (`normal` / `bold` or a number rounded to hundreds);
  `fontWeightBold` is imported as `null`. Explicit icons take priority. The
  importer resolves package icons to local paths, including scaled variants,
  and uses the profile GUID or VS shell type for omitted icons. Dynamic
  `Windows.Terminal.VisualStudio` profiles get missing launch fields from the
  installed VS Developer shell. After normalization, Settings deduplicates by
  trimmed lowercase name and assigns fresh ids.
  Before appending, a dialog asks whether the imported profiles should follow
  the app theme, because imported schemes carry a fixed dark background that
  cannot follow light/dark switching: **Follow app theme** clears `colorScheme`
  on the new profiles, **Keep imported colors** keeps the mapped schemes, and
  Cancel imports nothing. Appending reports `Imported N profile(s).` — an empty
  result shows `No Windows Terminal settings found.`, and a failure shows a
  toast with the English error text.
- **Delete** asks for inline confirmation; deleting the default profile clears
  `defaultProfileId`.

## Theme

The app-theme palette is built by `terminalThemeFromTokens()`, which reads the
app's CSS custom properties (`--card`, `--foreground`, `--primary`,
`--muted-foreground`, `--accent`, `--destructive`, `--success`, `--info`, and the
graph colours) and builds an xterm theme from them, accepting `hsl` triplets,
`oklch` and hex. A `MutationObserver` on the `<html>` class re-derives the theme,
so switching light/dark recolours an open terminal immediately (unless the
profile has a fixed colour scheme). Hardcoded fallbacks exist for the case where
a token cannot be parsed.

## Limits

- **Tabs, scrollback, layout and running shells are not persisted.** There is no
  session restore. Only the global appearance and profiles in
  `config::dir()/terminal/terminal.json` survive a restart.
- **No administrator elevation.** A UAC-elevated process cannot be attached back
  to the current ConPTY, so elevated profiles are out of scope.
- **No variable font axes, font features, built-in glyphs or full-colour emoji.**
  ConPTY and xterm's canvas renderer do not support them here.
- **No custom colour schemes.** Only the seven built-in schemes and the app
  theme are available; Windows Terminal custom schemes are not imported.
- **Profiles apply only to the standalone terminal page.** The Git repository
  terminal takes the global appearance (font stack, line height, cell width,
  weights) at its fixed 12 px size and has no profile menu; the SSH terminal
  takes the global appearance; the Scoop run terminal only picks up the default
  font stack.
- **Limits**: at most 64 profiles, `tabStopWidth` 1–16, icon files up to 512 KiB
  in the six listed formats.
- **No flow control.** Heavy output floods the event bus instead of being
  throttled; scrollback is xterm's 5 000 lines, which bounds memory but not the
  event rate.
- **No maximum tab count** and no split panes.
- stdout and stderr are merged by the pty, so the terminal cannot tell them
  apart — which is what a real console does too.

## Wiring this module into another app

1. Add `portable-pty`, `base64` and `font-kit` to `src-tauri/Cargo.toml`.
2. Register the five `local_shell_*` commands and the six `terminal_*`
   commands through `invoke.rs`, `build.rs`, `capabilities/default.json` and
   `permissions/autogenerated/*.toml`; the profile editor window label
   `terminal-profile` must be in the capability's window list.
3. The frontend needs `src/components/terminal/xterm-host.tsx`
   (`@xterm/xterm` + `@xterm/addon-fit` + `@xterm/addon-image`), `src/lib/fonts/stack.ts`,
   `src/lib/terminal/{settings,schemes,profiles,theme,profile-window}.ts`,
   the pages and the `windows/terminal-profile` editor window.
4. Persisted state belongs under `config::dir()/terminal/terminal.json`; the
   Settings window and the profile editor window are its only writers.
5. On Windows 10 build 19041 and later, load the matching `conpty.dll` and
   `OpenConsole.exe` pair from `resources/conpty/<arch>` before the first PTY.
   `tauri.windows.conf.json` packages the files and their MIT license. The
   loader verifies both hashes before loading the DLL by absolute path. Older
   supported builds (1809 onward) or a missing or invalid pair use the default
   backend, which can discard Sixel before xterm ever sees it.

## Troubleshooting

| Symptom                                  | Likely cause                                                                                                           |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| The tab is blank and no prompt appears   | `local_shell_start` failed; with a profile, the command line or starting directory is wrong                            |
| ImageMagick exits without showing an image | Run `magick sample.png -colors 64 sixel:-` directly. Check the packaged ConPTY pair, not just `ya env` or Chafa.     |
| Output appears but keystrokes do nothing | The session id in the write call no longer matches a live session                                                      |
| Text arrives garbled                     | The shell writes a non-UTF-8 codepage (`chcp 65001` fixes it)                                                          |
| Chinese or icon glyphs show as boxes     | The primary and fallback fonts lack the glyphs and no listed fallback covers them                                      |
| The window freezes while a command runs  | The command is printing megabytes — there is no throttling                                                             |
| A closed tab leaves an orphan process    | The child ignored the kill, or the app was terminated before `local_shell_kill` ran                                    |
| The font list is empty                   | `font-kit` found no system fonts; the picker falls back to `Consolas`                                                  |
| Colours are wrong after a theme change   | The theme token was an unsupported colour form and the fallback palette was used, or the profile fixes a colour scheme |
| Import finds nothing                     | No Windows Terminal `settings.json` exists at the standard `LOCALAPPDATA` paths                                        |
| Imported profiles are missing            | Their names were blank, `Defaults`, or already present (duplicates are skipped)                                        |
| A generic terminal icon appears instead | Check the image format, 512 KiB limit and file access. For `ms-appx` icons, check the Windows Terminal installation. |
