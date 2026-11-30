// Startup section command service.
//
// Thin, one-to-one wrappers over the `autostart_*` Rust commands. Argument keys
// are camelCase here; Tauri maps them onto the snake_case Rust parameters. This
// module is frozen for W1: components and the settings hook use it as-is.
//
// Rejected calls throw the command's `{ code, message }` object; use
// `isAutostartError` and `autostartErrorKey` to translate it.

import { invokeCommand } from "../../base";
import type { AutostartConfig, AutostartStatus, AutostartView } from "./types";

/** The saved startup configuration. */
export function autostartGet(): Promise<AutostartConfig> {
  return invokeCommand<Record<string, never>, AutostartConfig>("autostart_get", {});
}

/** The current session, system registration, availability and last run. */
export function autostartStatus(): Promise<AutostartStatus> {
  return invokeCommand<Record<string, never>, AutostartStatus>("autostart_status", {});
}

/** Saves the configuration and returns the new view. */
export function autostartSet(config: AutostartConfig): Promise<AutostartView> {
  return invokeCommand<{ config: AutostartConfig }, AutostartView>("autostart_set", { config });
}

/** Re-applies the saved intent to the system startup entries. */
export function autostartRepair(): Promise<AutostartView> {
  return invokeCommand<Record<string, never>, AutostartView>("autostart_repair", {});
}

/** Runs the module startup once, for the test button. */
export function autostartRunNow(): Promise<AutostartView> {
  return invokeCommand<Record<string, never>, AutostartView>("autostart_run_now", {});
}

/** Relaunches the app elevated. Rejects with `cancelled` if UAC is dismissed. */
export function autostartRestartAsAdmin(): Promise<void> {
  return invokeCommand<Record<string, never>, void>("autostart_restart_as_admin", {});
}

/** Whether the current process already runs elevated. */
export function autostartIsAdmin(): Promise<boolean> {
  return invokeCommand<Record<string, never>, boolean>("autostart_is_admin", {});
}
