# Memory Pill

The main window's title bar carries a memory pill at its left edge, next to the
app title: a live figure for the memory WingHarness and its child processes use,
and a button that empties their working sets. The title bar is part of the app
shell, so the pill is visible on every page of the main window — it is not a
page of its own and opens no window.

## What the figure counts

`memory_status` sums the working set of the calling process and every process
below it in the parent tree — the Rust process, the WebView2 children, and
anything a plugin, a terminal or a feature spawned. The tree comes from a
ToolHelp process snapshot; because Windows reuses process ids, a candidate
child is accepted only when its creation time is not earlier than its parent's.

The pill refreshes every five seconds while the window is visible, and again
when the window becomes visible. Below 1 GB it shows whole megabytes; above, two
decimal places in GB. When the tree cannot be read — a non-Windows build, or a
refused handle — it shows `--` and the button is disabled.

## What cleanup does

`memory_trim` opens every process in the tree with
`PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA` and calls
`K32EmptyWorkingSet`. This is the same operation RAM tools call *Empty Working
Set*: the system pages the process's working set out, without releasing the
memory the process has committed. Cleanup is therefore a reduction of the
figure, not a cure — the app faults pages back in as it touches them, so the
number climbs again.

The command returns the total before and after, plus how many processes were
trimmed and how many refused the handle. The pill takes the `after` value and
toasts the difference. Trimming the webview can make the window hitch for a
moment, which is why it is an explicit click and never runs on a timer.

## Routes and files

There is no route: the component lives in the shared title bar.

| Path | Responsibility |
| --- | --- |
| `src/components/memory-meter.tsx` | The pill: polling, formatting, the cleanup click and its toast |
| `src/components/main-title-bar.tsx` | Places the pill in the title bar's left actions |
| `src/commands/services/memory/` | Typed wrappers for `memory_status` and `memory_trim` |
| `src-tauri/src/commands/memory.rs` | The process-tree walk, the working-set read and the cleanup |

Both commands are Windows-only; other platforms answer with an error and leave
the pill at `--`. Their ACL entries are `allow-memory-status` and
`allow-memory-trim` in `src-tauri/capabilities/default.json`.
