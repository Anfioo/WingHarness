import { afterEach, expect, it, vi } from "vitest";
import { backupTakeUiSettings, terminalGetSettings, terminalSaveSettings } from "@/commands";
import { applyRestoredUiSettings, collectBackupUiSettings } from "./backup-ui-settings";
import { DEFAULT_TERMINAL_APPEARANCE, LEGACY_TERMINAL_PREFS_KEY } from "./terminal/settings";

vi.mock("@/commands", () => ({
  backupTakeUiSettings: vi.fn(),
  terminalGetSettings: vi.fn(),
  terminalSaveSettings: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("imports legacy terminal appearance directly and never re-exports the retired key", async () => {
  const legacy = JSON.stringify({ fontSize: 19, fontFamily: "Mono, monospace" });
  const storage = {
    getItem: (key: string) => (key === LEGACY_TERMINAL_PREFS_KEY ? legacy : null),
    setItem: vi.fn(),
  };
  vi.stubGlobal("window", { localStorage: storage });
  vi.mocked(backupTakeUiSettings).mockResolvedValue({
    [LEGACY_TERMINAL_PREFS_KEY]: legacy,
    i18nextLng: "en",
    unrelated: "ignore",
  });
  const settings = { appearance: DEFAULT_TERMINAL_APPEARANCE, profiles: [], defaultProfileId: "" };
  vi.mocked(terminalGetSettings).mockResolvedValue(settings);
  await applyRestoredUiSettings();
  expect(terminalSaveSettings).toHaveBeenCalledWith({
    ...settings,
    appearance: expect.objectContaining({ fontSize: 19, fontFamily: "Mono" }),
  });
  expect(storage.setItem).toHaveBeenCalledExactlyOnceWith("i18nextLng", "en");
  expect(collectBackupUiSettings()).toEqual({});
});

it("leaves the terminal file alone when an archive has no legacy key", async () => {
  vi.mocked(backupTakeUiSettings).mockResolvedValue({});
  await applyRestoredUiSettings();
  expect(terminalGetSettings).not.toHaveBeenCalled();
  expect(terminalSaveSettings).not.toHaveBeenCalled();
});
