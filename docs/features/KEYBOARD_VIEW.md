# Keyboard Statistics

The **按键统计** (Keyboard Statistics) page counts this machine's keyboard and
mouse activity while the app is running and shows it back as a keycap heatmap,
a Top 10 ranking, a single-key detail bar and a trend chart for today, the last
7 days, this month and this year. It is one page in the main window — it opens
no window of its own — and a fresh layout places it in the sidebar under
**其他** (Other). Global collection is off by default and stores only key codes
and mouse aggregates, never typed text.

The engine is [`src-tauri/keyboard-view-core`](../../src-tauri/keyboard-view-core)
(crate `keyboard-view-core`, library `keyboard_view_core`). Tools3000 (GPL-3.0
with the Windows System & Runtime Linking Exception) was read for the page's
information architecture, keycap layout tables, auto-repeat filtering and
hook statistics semantics only; no code was copied. It is listed as
reference-only in [UPSTREAM_PROJECTS.md](../UPSTREAM_PROJECTS.md) and adds no
notice to `THIRD_PARTY_NOTICES.md`.

## Routes and files

| Route | Renders |
| --- | --- |
| `/keyboard-view` | The page: header, toolbar, policy bar, KPI cards, keycap heatmap, Top 10, key detail bar and trend chart |

| Path | Responsibility |
| --- | --- |
| `src/pages/keyboard-view/index.tsx` | Page shell inside `AppShell`; wires the eight child components to the hook |
| `src/hooks/use-keyboard-view.ts` | State orchestration: snapshot, range, selection, settings, clear, refresh, event-driven refresh (`visibilitychange` / focus / blur / `pagehide` / `pageshow`), 3 s snapshot polling, live pressed keys from page keyboard events, scroll-key guard, release-triggered refresh and toasts |
| `src/lib/keyboard-view/error-key.ts` | Maps a rejected command's `code` to `keyboardView.errors.*` |
| `src/lib/keyboard-view/format.ts` | `formatThousands`, `formatCompactCount`, `formatMouseMeters` (pixels to metres at 96 DPI) |
| `src/lib/keyboard-view/vk.ts` | Maps a DOM keyboard event to the statistics VK (side-specific modifiers, Numpad Enter to `0x10D`) |
| `src/commands/services/keyboard-view/` | Typed wrappers over the six `keyboard_view_*` commands and their DTOs |
| `src/components/keyboard-view/keycap-specs.ts` | 104 / 87 / 60 cluster tables (main, navigation, numpad), `ALL_KEYCAP_SPECS`, `findKeycapForVk`, `canonicalEntryForVk`, `buildTopKeyRanking` |
| `src/components/keyboard-view/keyboard-heatmap.tsx` | Three-cluster keycap heatmap with ResizeObserver geometry, heat tiers, shadcn-token theme palette, layout and palette switches, legend, lock LEDs/chips, live pressed state, peak/lock markers and selection |
| `src/components/keyboard-view/top-keys.tsx` | Top 10 ranking, linked with the heatmap selection |
| `src/components/keyboard-view/key-detail-bar.tsx` | Selected key's presses and share of the period |
| `src/components/keyboard-view/stats-toolbar.tsx` | Range switch, refresh, clear today / clear all with confirmation |
| `src/components/keyboard-view/policy-bar.tsx` | Collection and auto-repeat switches, paused / unsupported / not-running banners |
| `src/components/keyboard-view/kpi-cards.tsx` | Four KPI cards: all-time keys, period keys, mouse clicks, mouse travel and scrolls |
| `src/components/keyboard-view/trend-chart.tsx` | Calendar-filled SVG trend chart with hover readout, peak and daily average |
| `src/i18n/locales/<code>/keyboardView.json` | The `keyboardView.*` namespace for all twelve languages, key-for-key identical |
| `src/i18n/locales/<code>/sidebar-nav.json` | `groupKeyboardView` and `routes.keyboardView` for all twelve languages |
| `src-tauri/keyboard-view-core/src/lib.rs` | Module exports, `KeyboardViewState`, `start_background`, `shutdown` |
| `src-tauri/keyboard-view-core/src/commands.rs` | The six `#[tauri::command]` thin forwarders |
| `src-tauri/keyboard-view-core/src/error.rs` | `KeyboardViewError { code, message, detail? }` and its kebab-case codes |
| `src-tauri/keyboard-view-core/src/paths.rs` | `CONFIG_DIR`, `ensure_dir`, `stats_path`, `settings_path` |
| `src-tauri/keyboard-view-core/src/models.rs` | DTOs, `StatsRange`, `KeyboardLayout`, `HeatmapPalette`, `RawDelta`, `StatsQuery` |
| `src-tauri/keyboard-view-core/src/repeat_filter.rs` | `[AtomicU64; 8]` press bitmap for 512 slots and `pressed_slots()` |
| `src-tauri/keyboard-view-core/src/vk.rs` | `normalize_stats_vk` (numpad Enter to `0x10D`) and the reserved VK table |
| `src-tauri/keyboard-view-core/src/hook.rs` | Lock-free counters, consistent `drain_pending`, `pressed_vks`, pure `apply_key_event` / `apply_mouse_event` |
| `src-tauri/keyboard-view-core/src/hook_windows.rs` | `WH_KEYBOARD_LL` / `WH_MOUSE_LL` thread with synchronized `stop()` teardown (`cfg(windows)`) |
| `src-tauri/keyboard-view-core/src/store.rs` | Atomic JSON write (`<file>.tmp` → `sync_all` → rename) and corrupt-file backup |
| `src-tauri/keyboard-view-core/src/stats.rs` | `StatsEngine`: loading, cross-day rollover, flusher, period aggregation, trend |
| `src-tauri/keyboard-view-core/src/settings.rs` | `settings.json` load/save, defaults, missing-field fill |
| `src-tauri/keyboard-view-core/src/locks.rs` | Caps / Num / Scroll lock state |
| `src-tauri/permissions/autogenerated/keyboard_view_*.toml` | One generated permission per command |

There is no `standalonePaths` entry and no window record: everything happens in
the main window. The sidebar group `keyboardView` is deliberately absent from
`DEFAULT_GROUP_IDS`, so `resolveSidebar` puts the entry into **其他** for both a
fresh layout and an existing custom `sidebar.json`.

## Page structure

```
/keyboard-view
├── header        title and subtitle
├── StatsToolbar  today / 7d / month / year, refresh, clear today, clear all
├── PolicyBar     enable switch, count-repeat switch, paused / unsupported / not-running banners
├── KpiCards      all-time keys, period keys, mouse clicks, mouse travel and scrolls
├── KeyboardHeatmap  104 / 87 / 60, theme / nebula / thermal, lock lamps, keycaps
├── TopKeys       Top 10 ranking
├── KeyDetailBar  selected key's presses and share
└── TrendChart    calendar-filled trend with peak and daily average
```

- **Loading and errors** — the first load shows a loading line; a failed
  command shows an alert banner with the localized error and a **Retry** button.
  Empty history still renders the full page with zero counts.
- **Toolbar** — switching the range reloads the snapshot immediately and clears
  the selected key. Refresh spins while a request is in flight. **Clear today**
  and **Clear all** go through the shared confirmation dialog; the destructive
  buttons are disabled while a request or the dialog is active.
- **Policy bar** — the count-repeat switch is disabled while collection is off.
  When collection is off the paused banner offers to turn it on; when the
  platform does not support the hook the enable switch is disabled; when the
  settings say enabled but the hook is not running the not-running warning
  appears.
- **KPI cards** — all-time keys (`totalKeys`), the period's keys (title follows
  the range), left + right clicks with a left/right proportion bar, and mouse
  travel converted at 96 DPI plus the scroll count.
- **Top 10** — key codes are merged by canonical key, sorted by count and then
  by VK; the empty state is shown when nothing is recorded.
- **Key detail bar** — shows the key's name, its presses in the selected period
  and the share of the period's keystrokes (0% when the period total is 0), with
  a clear-selection button. Without a selection it shows the hint.
- **Trend chart** — an SVG line and area chart with the keystrokes as the
  primary series and clicks as the secondary series; hovering shows the bucket
  key, keys and clicks; the header shows the peak and the daily average.

## Period semantics

All dates are local calendar dates. `trend` is always calendar-filled from
oldest to newest; missing days are zero, never skipped. `clicks` is
`leftClicks + rightClicks`. `totalKeys` is the sum of every valid date entry in
`stats.json`, regardless of the selected range. Within each drained delta
`totalKeys` equals the sum of `keyMap` entries, so the totals and the heatmap
always agree.

| Range | `period` | `trend` |
| --- | --- | --- |
| `today` | today | the last 7 calendar days (today included) |
| `7d` | the last 7 calendar days | the same 7 days |
| `month` | the 1st of this month through today | every day from the 1st through today |
| `year` | January 1st through today | 12 monthly buckets `YYYY-MM`, months not yet reached are 0 |

The daily average in the trend chart divides the period's keystrokes by the
elapsed calendar days: 7 for `today` and `7d`, the day of the month for `month`
and the elapsed days of the year for `year`, so future months do not dilute it.

## Collection and privacy

- **Off by default** — `settings.json` ships with `enabled: false` and
  `countKeyRepeat: false`. Nothing is counted until the enable switch in the
  policy bar is turned on and the hook installs successfully.
- **What is stored** — per-day VK counters (`keyMap`, keyed by the decimal
  statistics VK: 0..511, with `269` / `0x10D` for the extended numpad Enter),
  total keystrokes, left and right clicks, scroll count and mouse travel in
  pixels. No text, window titles, process names or per-event timestamps are
  recorded, and no key content is logged.
- **What the hook does** — a dedicated thread installs `WH_KEYBOARD_LL` and
  `WH_MOUSE_LL` and runs a `GetMessageW` loop. The callbacks only touch atomics
  and the press bitmap: no locks, no allocation, no I/O, and every branch ends
  in `CallNextHookEx`, so input is observed but never blocked. Injected events
  and reserved or unassigned VK codes are skipped; `VK_RETURN` with the
  extended flag is normalized to `0x10D`.
- **Auto-repeat** — a press bit per VK slot is set on key-down and cleared on
  every key-up. The first physical press always counts; OS auto-repeat events
  count only while **Count held-key repeats** is on.
- **Mouse** — left and right button downs and wheel events are counted; pointer
  travel is the Euclidean distance between consecutive positions, skipping any
  single step over 2000 px.
- **Lifecycle** — the hook runs for as long as the app runs once enabled, so
  leaving the statistics page keeps counting. Turning the switch off stops and
  uninstalls the hook immediately and clears the press bitmap; turning it back
  on re-installs the hook and resets the bitmap again. `stop()` posts `WM_QUIT`
  and waits (up to 2 s) for the hook thread to exit under the lifecycle lock, so
  the old `UnhookWindowsHookEx` finishes before a following `start()` installs
  new hooks. `start()` installs the hooks first and resets the press bitmap only
  after a successful install. Injected events never touch the bitmap; an
  injected key-up cannot clear a physically held key, while a non-injected
  key-up for a reserved/unassigned VK clears its stale press bit.
- **Pressed keys (backend)** — while the hook is running,
  `keyboard_view_pressed_keys` returns the statistics VKs of the keys
  physically held down, ascending. It returns an empty list while the hook is
  stopped. The same press bitmap that filters auto-repeat answers the query,
  so Shift+W and other multi-key combos report every held key. This command is
  an optional query; the page's live keycap highlight does not depend on it.
- **Live press display** — while the page is active and visible, the page
  listens to DOM `keydown` / `keyup` events directly and maps each event to its
  statistics VK (left/right modifiers get their side-specific VKs, Numpad
  Enter becomes `0x10D`). A held key lights its keycap immediately and releases
  on keyup; OS auto-repeat keydowns are idempotent. The display works even
  when global collection is paused or the hook is not installed, because it
  only observes keys pressed on the page itself. Window blur, `pagehide`,
  visibility loss and leaving the page clear the pressed set so no keycap can
  stick.
- **Counter consistency** — `drain_pending` derives `total_keys` from the sum of
  the per-key slots it drains instead of a separate atomic counter, so a key-down
  landing mid-drain can never desynchronize `keyMap` from `totalKeys`; every
  delta satisfies `sum(keyMap) == totalKeys`.
- **Flushing** — a background thread drains the atomic counters every 2 seconds;
  `keyboard_view_snapshot`, `clear_today` and `clear_all` drain before they act,
  and app exit stops the hook and flushes once more.
- **Event-driven refresh** — while the page is active and visible,
  `visibilitychange`, window `focus` / `blur`, `pagehide` / `pageshow`, and a
  cached page becoming active again drive state directly. Re-entering visibility
  or gaining focus immediately pulls one silent snapshot, so counts that were
  flushed while the window was unfocused show up at once instead of waiting for
  the next poll; blur / `pagehide` / hiding clears
  the pressed set so a held key can never stick. Silent failures log a
  `console.warn` in English and keep the last good snapshot instead of showing
  an error banner.
- **Polling** — while collection is enabled and the page is active and visible,
  the page polls `keyboard_view_snapshot` every 3 seconds; polling pauses while
  the page is hidden or inactive. The live press display reads DOM key events
  instead of polling IPC. The press → all released transition triggers one
  throttled silent snapshot refresh (at most once every 600 ms) so typing
  appears on the heatmap right away. There are no Tauri events for this page.
- **Scroll-key guard** — while the page is active, visible and collection is
  enabled, `keydown` calls `preventDefault()` for `Space`, `ArrowUp`,
  `ArrowDown`, `ArrowLeft`, `ArrowRight`, `PageUp` and `PageDown` so typing and
  Space do not scroll the page. Inputs, textareas, selects and contenteditable
  elements are untouched; Space on a normal button still activates it, while
  Space on a keycap (`data-keycap`) is suppressed so it lights up the keycap
  without toggling its selection.

## Data files

Everything lives under `config::dir()/keyboard-view/` (the root crate sets
`keyboard_view_core::paths::CONFIG_DIR` to `config::dir().join("keyboard-view")`
at startup). Only two files are written there:

```json
// stats.json
{
  "version": 1,
  "days": {
    "2026-12-27": {
      "date": "2026-12-27",
      "totalKeys": 1234,
      "leftClicks": 88,
      "rightClicks": 12,
      "mouseDistance": 52034.5,
      "scrolls": 41,
      "keyMap": { "65": 120, "269": 3 }
    }
  }
}
```

```json
// settings.json
{
  "version": 1,
  "enabled": false,
  "countKeyRepeat": false,
  "keyboardLayout": "104",
  "heatmapPalette": "theme"
}
```

- **Atomic writes** — both files are written as `<file>.tmp`, flushed with
  `sync_all` and renamed over the target, so no `.tmp` file is left behind.
- **Corrupt files** — a file that cannot be parsed (including an unknown
  `keyboardLayout` or `heatmapPalette` value) is moved aside as
  `<file>.bak-<unix seconds>` (with a `-1`, `-2` … suffix if that name exists)
  and the engine starts from an empty history or the default settings. A
  missing file is not written back.
- **Settings defaults** — `enabled: false`, `countKeyRepeat: false`,
  `keyboardLayout: "104"`, `heatmapPalette: "theme"`. Missing fields are filled
  from the defaults; an unknown `version` falls back to the defaults without a
  backup.
- **No pruning** — history is never trimmed automatically; only **Clear today**
  and **Clear all** remove entries.

## Commands and error codes

| Command | Arguments | Returns |
| --- | --- | --- |
| `keyboard_view_snapshot` | `range: "today" \| "7d" \| "month" \| "year"` | `StatsSnapshot` |
| `keyboard_view_settings_update` | `settings: StatsSettings` | the normalized, persisted `StatsSettings` |
| `keyboard_view_clear_today` | — | `()` |
| `keyboard_view_clear_all` | — | `()` |
| `keyboard_view_lock_states` | — | `KeyboardLockStates` |
| `keyboard_view_pressed_keys` | — | `Vec<u32>` / `number[]`: statistics VKs currently held down by the hook, ascending (empty while paused; the page's live keycaps use local key events) |

DTOs use camelCase on the wire:

```text
DailyStats        = { date, totalKeys, leftClicks, rightClicks, mouseDistance, scrolls, keyMap }
StatsSettings     = { enabled, countKeyRepeat, keyboardLayout, heatmapPalette }
TrendPoint        = { key, keys, clicks }
CollectionStatus  = { hookRunning, platformSupported }
KeyboardLockStates = { capsLock, numLock, scrollLock }
StatsSnapshot     = { range, today, period, trend, totalKeys, settings, collection, lockStates }
```

`keyboard_view_settings_update` starts the hook before saving when `enabled`
becomes true. A hook start failure returns `hook-failed` and neither persists
nor updates the in-memory settings; a save failure stops the hook again if this
call started it.

Errors serialize as `{ code, message, detail? }`; the frontend branches on
`code` and localizes with `keyboardView.errors.*`:

| `code` | When |
| --- | --- |
| `unsupported-platform` | a collection or lock capability is requested on a non-Windows platform |
| `invalid-input` | a settings value is rejected |
| `not-found` | reserved; queries fall back to empty data instead |
| `io` | `stats.json` / `settings.json` could not be read or written |
| `hook-failed` | `SetWindowsHookExW` failed or the hook thread could not start |
| `internal` | anything else, including an unavailable data directory |

## Heatmap

- **Layouts** — three clusters sit side by side with a gap between them:
  - **Main block (15u)** — optional function row (Esc + gap + F1–F4 + gap +
    F5–F8 + gap + F9–F12, with the three gaps proportioned so the row is exactly
    15u wide) above five alphanumeric rows.
  - **Navigation cluster (3u)** — `Prt / Scr / Pau` at function-row height,
    a section gap, `Ins / Home / PgUp`, `Del / End / PgDn`, one blank key-height
    row, `[blank, ↑, blank]` and `[←, ↓, →]`.
  - **Numpad cluster (4u)** — a lock LED strip at function-row height
    (`Num / Caps / Scroll` LEDs), a section gap, `Num / * -`, the 3-column digit
    block with a 2u `0`, and the two 2-row-tall keys `+` and `Ent` on the right.
  - **104** renders main + navigation + numpad; **87 TKL** renders main +
    navigation; **60 compact** renders only the five main rows with no function
    row. The choice is saved to `settings.json` as `keyboardLayout` and survives
    a restart.
- **Geometry** — a `ResizeObserver` measures the keyboard stage width and solves
  the unit size, gap, key height and function-row height from the reference
  formula (104: 22u / 19 gaps / 2 cluster gaps; 87: 18 / 16 / 1; 60: 15 / 14 / 0;
  unit clamped to 22..max unit), with shorter function-row keycaps. A container
  narrower than the minimum keyboard width scrolls horizontally instead of
  clipping or overflowing the card.
- **Heat tiers** — each keycap sums the counts of its mapped VKs. The scale is
  the maximum count across every keycap spec in all layouts (`ALL_KEYCAP_SPECS`);
  a key with count 0 uses the base colour for its role (alpha or modifier), and
  non-zero keys map to four tiers by `(count / max) ^ 0.48` with thresholds
  0.3, 0.58 and 0.84. Keycaps render as 3D caps with a darker skirt, face
  gradient/highlight, fine border and bottom shadow; the top tier can add a soft
  glow. A non-function-row keycap with count > 0 shows its count inline in
  compact form (`1.2k`, `1.2M`) when it is wide enough; function-row keys never
  show inline counts. Homing bumps on F, J and Numpad 5 show while no inline
  count is displayed.
- **Peak and lock markers** — the period's peak key (scaled over all specs) gets
  an amber border and a gold dot in its top-right corner; Caps Lock, Num Lock
  and Scroll Lock keycaps get a green dot in the top-left corner while the lock
  is active.
- **Palettes** — `theme` derives its tiers live from the app's shadcn theme CSS
  variables (`--primary`, `--primary-foreground`, `--card`, `--background`,
  `--foreground`, `--muted`, `--muted-foreground`, `--border`, `--accent`) via
  `var(--...)` / `color-mix(in oklch, var(--primary) …%, var(--card))`, so
  switching the theme preset or light/dark mode repaints the keyboard
  immediately without a hard-coded hex table. `nebula` (purple/pink neon) and
  `thermal` (green, amber, orange, red) keep explicit light and dark colour
  tables and re-render as soon as the `dark` class changes (MutationObserver).
  The choice is saved as `heatmapPalette`. The palette buttons in the title row
  carry a colour dot.
- **Interaction and pressed state** — clicking a keycap selects its canonical
  VK; clicking the same keycap again, clicking empty space in the heatmap, or
  clicking a Top 10 row again clears the selection. The selected keycap keeps a
  highlighted outline and `aria-pressed`, and the key detail bar shows its
  presses and share of the period. Keycaps are buttons marked with `data-keycap`
  and `aria-label` / `title` text that names the key and its count. While the
  page is visible and collection is enabled, a keycap whose `vks` intersect the
  live pressed set sinks deeper and repaints its face, skirt and label with the
  theme's `--primary` / `--primary-foreground` colours plus a thick accent ring
  and glow, marked with `data-pressed` (separate from the selection
  `aria-pressed`); it recovers when the key is released, and simultaneous keys
  and combos such as Shift+W light up correctly.
- **Lock lamps** — Caps, Num and Scroll lock states come from the snapshot's
  `lockStates` (refreshed with every snapshot). In the 104 layout the three LEDs
  sit in the lock strip at the top of the numpad instead of the header; 87 and
  60 keep the three header chips. The legend (`Less` → four swatches → `More`)
  sits below the keyboard.

## Clearing and persistence

- **Clear today** removes only today's entry; earlier days stay intact.
- **Clear all** removes every day.
- Both ask for confirmation first and discard pending hook increments before
  writing; cancelling leaves the data untouched. Success and failure are shown
  as toasts.
- Collection switches, layout and palette are persisted in `settings.json` on
  every change; enabling or changing the repeat policy shows a confirmation
  toast, while layout and palette switches show their effect immediately.
- After a restart, statistics, switches, layout and palette are restored from
  the two files under `config::dir()/keyboard-view/`.

## Coexistence with `space-preview-core`

The space preview agent in `space-preview-core` installs its own low-level
keyboard hook. The two hooks are independent: both callbacks only read input,
take no locks and always forward through `CallNextHookEx`, so neither waits on
the other and neither ever calls `UnhookWindowsHookEx` on the other's hook. Both
can be enabled at the same time; the space preview's Space key handling and the
statistics counters keep working.

## Tests and acceptance

```powershell
cd src-tauri
cargo check -p keyboard-view-core
cargo test -p keyboard-view-core
cd ..
pnpm build
pnpm exec eslint src/pages/keyboard-view src/components/keyboard-view src/hooks/use-keyboard-view.ts src/lib/keyboard-view src/commands/services/keyboard-view
pnpm exec prettier --check src/pages/keyboard-view src/components/keyboard-view src/hooks/use-keyboard-view.ts src/lib/keyboard-view src/commands/services/keyboard-view src/i18n/locales/*/keyboardView.json
```

- **Rust unit tests** cover the repeat filter (first press, filtered and counted
  auto-repeat, key-up, out-of-range slots, reset, `pressed_slots` ordering),
  `pressed_vks` while stopped, `stop()` clearing the press bitmap,
  injected / reserved key-up bitmap clearing without fake counts,
  `drain_pending` total/count consistency across drains, VK normalization and
  the reserved range table, store round-trip / no `.tmp` / corrupt backup, stats
  merge, cross-day rollover, all four periods and their trend shapes, clear
  today / clear all, settings defaults, round-trip, corrupt and unknown values
  and the pure hook event logic. The one test that installs real Win32 hooks is
  marked `#[ignore]`.
- **Frontend checks** — `pnpm build`, the targeted ESLint and Prettier commands
  above, and `pnpm exec vitest run src/i18n/locales.test.ts` (twelve-language
  structure).
- **Manual checklist** — sidebar entry under Other for a fresh and an existing
  `sidebar.json`; first open shows the paused banner; enabling collection makes
  keys, clicks, scrolls and travel grow within a few seconds and a key release
  refreshes the heatmap immediately; held keys, Shift+W combos and the page
  returning from hidden/focus loss show the pressed state and refresh at once;
  the repeat switch behaves as described; range switching updates every block;
  layout and palette switch and persist, and switching the app's theme preset
  or light/dark mode repaints the `theme` palette; the legend sits below the
  keyboard and the 104 lock strip replaces the header lamps; keycap and Top 10
  selection stay linked; lock lamps match the system; clear today / clear all
  require confirmation; Space and arrow / page keys do not scroll the page while
  typing on the heatmap and Space on keycaps does not toggle selection; holding
  a key shows a prominent pressed state; restart keeps
  statistics and settings; `config::dir()/keyboard-view/` holds only
  `stats.json` and `settings.json`; space preview and statistics work together;
  turning collection off stops counting; a corrupt `stats.json` is backed up
  and the page starts from empty data.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| The enable switch is greyed out | The platform is not Windows; the unsupported banner explains it |
| Turning collection on shows `hookFailed` | `SetWindowsHookExW` failed in this session; the settings stay disabled |
| The not-running banner appears | Settings say enabled but the hook thread is gone; refresh or toggle the switch |
| Counts do not grow while typing | Collection is off, the hook is not running, or the page is hidden/inactive (polling pauses while not visible); focus and visibility changes refresh immediately |
| Pressed keycaps do not light up | The page is hidden or inactive, or the window is not focused; the page listens to its own DOM key events, and collection does not need to be enabled for the highlight |
| Space or arrow keys scroll the page | Collection is off or the page is inactive/hidden; the scroll-key guard only acts while the page is active, visible and collecting |
| Settings reset to defaults | `settings.json` was unreadable; look for `settings.json.bak-*` |
| History is empty after startup | `stats.json` was missing or corrupt; look for `stats.json.bak-*` |
| A keycap count looks lower than expected | Several VKs map to one keycap and are summed; only physical presses count unless repeats are enabled |

## Licence

Reference only; no upstream code is in this repository. Tools3000 is GPL-3.0
with the Windows System & Runtime Linking Exception and was read for behaviour
only. The porting record is
[UPSTREAM_PROJECTS.md](../UPSTREAM_PROJECTS.md).
