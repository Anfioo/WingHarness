import { invokeCommand } from "../../base";
import type { TerminalProfile, TerminalSettings, TerminalWindowsImport } from "./types";

/** Emitted by the backend after terminal_save_settings writes terminal.json. */
export const TERMINAL_SETTINGS_CHANGED_EVENT = "terminal-settings-changed";

export function terminalGetSettings(): Promise<TerminalSettings> {
  return invokeCommand<Record<string, never>, TerminalSettings>("terminal_get_settings", {});
}

export function terminalSaveSettings(settings: TerminalSettings): Promise<TerminalSettings> {
  return invokeCommand<{ settings: TerminalSettings }, TerminalSettings>("terminal_save_settings", {
    settings,
  });
}

export function terminalSaveProfile(profile: TerminalProfile): Promise<TerminalSettings> {
  return invokeCommand<{ profile: TerminalProfile }, TerminalSettings>("terminal_save_profile", {
    profile,
  });
}

export function terminalWindowsImport(): Promise<TerminalWindowsImport> {
  return invokeCommand<Record<string, never>, TerminalWindowsImport>("terminal_windows_import", {});
}

export function terminalIconData(path: string): Promise<string> {
  return invokeCommand<{ path: string }, string>("terminal_icon_data", { path });
}

export function terminalDefaultIcon(): Promise<string | null> {
  return invokeCommand<Record<string, never>, string | null>("terminal_default_icon", {});
}
