import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalSettings } from "@/commands/services/terminal/types";

const terminalGetSettings = vi.fn();
const terminalSaveSettings = vi.fn();

vi.mock("@/commands/services/terminal", () => ({
  terminalGetSettings: (...args: unknown[]) => terminalGetSettings(...args),
  terminalSaveSettings: (...args: unknown[]) => terminalSaveSettings(...args),
}));

import {
  DEFAULT_TERMINAL_APPEARANCE,
  LEGACY_TERMINAL_PREFS_KEY,
  clearLegacyTerminalPrefs,
  loadTerminalSettingsOnce,
  migrateLegacyTerminalPrefs,
} from "./settings";

function makeStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

function baseSettings(): TerminalSettings {
  return {
    appearance: { ...DEFAULT_TERMINAL_APPEARANCE },
    profiles: [],
    defaultProfileId: "",
  };
}

describe("terminal settings", () => {
  let storage: Storage;

  beforeEach(() => {
    storage = makeStorage();
    vi.stubGlobal("localStorage", storage);
    terminalGetSettings.mockReset();
    terminalSaveSettings.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("exposes the documented defaults", () => {
    expect(DEFAULT_TERMINAL_APPEARANCE).toEqual({
      fontFamily: "Consolas",
      fallbackFontFamily: "",
      fontSize: 14,
      lineHeight: 1,
      columnWidth: 1,
      fontWeight: 400,
      fontWeightBold: 700,
      tabStopWidth: 4,
      autoWrap: true,
      highlightCurrentLine: true,
    });
    expect(LEGACY_TERMINAL_PREFS_KEY).toBe("local-terminal-prefs");
  });

  it("is a no-op when the legacy key is missing", () => {
    const settings = baseSettings();
    const result = migrateLegacyTerminalPrefs(settings);
    expect(result.migrated).toBe(false);
    expect(result.settings).toBe(settings);
  });

  it("merges legacy fields, collapses a CSS stack and clamps numbers", () => {
    storage.setItem(
      LEGACY_TERMINAL_PREFS_KEY,
      JSON.stringify({
        fontFamily: '"Fira Code", monospace',
        fontSize: 100,
        tabStopWidth: 0,
        autoWrap: false,
        highlightCurrentLine: false,
        unknown: "ignored",
      })
    );
    const profiles = [
      {
        id: "p1",
        name: "Pwsh",
        commandLine: "",
        startingDirectory: "",
        icon: "",
        tabTitle: "",
        tabColor: "",
        hidden: false,
        colorScheme: "",
        fontFamily: null,
        fallbackFontFamily: null,
        fontSize: null,
        lineHeight: null,
        columnWidth: null,
        fontWeight: null,
        fontWeightBold: null,
      },
    ];
    const result = migrateLegacyTerminalPrefs({ ...baseSettings(), profiles });
    expect(result.migrated).toBe(true);
    expect(result.settings.appearance).toEqual({
      ...DEFAULT_TERMINAL_APPEARANCE,
      fontFamily: "Fira Code",
      fontSize: 72,
      tabStopWidth: 1,
      autoWrap: false,
      highlightCurrentLine: false,
    });
    expect(result.settings.profiles).toBe(profiles);
    expect(storage.getItem(LEGACY_TERMINAL_PREFS_KEY)).not.toBeNull();
  });

  it("ignores unparseable legacy data and clears the key on request", () => {
    storage.setItem(LEGACY_TERMINAL_PREFS_KEY, "{broken");
    expect(migrateLegacyTerminalPrefs(baseSettings()).migrated).toBe(false);

    clearLegacyTerminalPrefs();
    expect(storage.getItem(LEGACY_TERMINAL_PREFS_KEY)).toBeNull();
  });

  it("saves once and clears the legacy key after a successful migration", async () => {
    storage.setItem(LEGACY_TERMINAL_PREFS_KEY, JSON.stringify({ fontSize: 18 }));
    const loaded = baseSettings();
    terminalGetSettings.mockResolvedValue(loaded);
    const saved: TerminalSettings = {
      ...baseSettings(),
      appearance: { ...DEFAULT_TERMINAL_APPEARANCE, fontSize: 18 },
    };
    terminalSaveSettings.mockResolvedValue(saved);

    expect(await loadTerminalSettingsOnce()).toEqual(saved);
    expect(terminalSaveSettings).toHaveBeenCalledWith(saved);
    expect(storage.getItem(LEGACY_TERMINAL_PREFS_KEY)).toBeNull();
  });

  it("keeps the legacy key when saving the migration fails", async () => {
    storage.setItem(LEGACY_TERMINAL_PREFS_KEY, JSON.stringify({ fontSize: 18 }));
    terminalGetSettings.mockResolvedValue(baseSettings());
    terminalSaveSettings.mockRejectedValue(new Error("disk full"));

    const result = await loadTerminalSettingsOnce();
    expect(result.appearance.fontSize).toBe(18);
    expect(storage.getItem(LEGACY_TERMINAL_PREFS_KEY)).not.toBeNull();
  });

  it("returns the backend settings unchanged without a legacy key", async () => {
    const loaded = baseSettings();
    terminalGetSettings.mockResolvedValue(loaded);
    expect(await loadTerminalSettingsOnce()).toBe(loaded);
    expect(terminalSaveSettings).not.toHaveBeenCalled();
  });
});
