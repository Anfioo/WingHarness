import { describe, expect, it } from "vitest";
import type {
  TerminalAppearancePrefs,
  TerminalProfile,
  TerminalSettings,
} from "@/commands/services/terminal/types";
import {
  adaptImportedProfiles,
  defaultProfile,
  profileIconSource,
  profileTabLabel,
  resolveTerminalAppearance,
  TERMINAL_ICONS,
  visibleProfiles,
} from "./profiles";

const appearance: TerminalAppearancePrefs = {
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
};

function profile(patch: Partial<TerminalProfile>): TerminalProfile {
  return {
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
    ...patch,
  };
}

function settingsWith(profiles: TerminalProfile[], defaultProfileId = ""): TerminalSettings {
  return { appearance, profiles, defaultProfileId };
}

describe("resolveTerminalAppearance", () => {
  it("returns the global values when there is no profile", () => {
    expect(resolveTerminalAppearance(appearance, null)).toEqual({
      fontFamily: "Consolas",
      fallbackFontFamily: "",
      fontSize: 14,
      lineHeight: 1,
      columnWidth: 1,
      fontWeight: 400,
      fontWeightBold: 700,
    });
  });

  it("inherits null and blank fields and applies concrete overrides", () => {
    const resolved = resolveTerminalAppearance(
      appearance,
      profile({
        fontFamily: "  ",
        fallbackFontFamily: " JetBrains Mono ",
        fontSize: 18,
        lineHeight: null,
        columnWidth: 1.2,
        fontWeight: 600,
        fontWeightBold: null,
      })
    );
    expect(resolved).toEqual({
      fontFamily: "Consolas",
      fallbackFontFamily: "JetBrains Mono",
      fontSize: 18,
      lineHeight: 1,
      columnWidth: 1.2,
      fontWeight: 600,
      fontWeightBold: 700,
    });
  });

  it("ignores non-finite numbers", () => {
    const resolved = resolveTerminalAppearance(
      appearance,
      profile({ fontSize: Number.NaN, lineHeight: Number.POSITIVE_INFINITY })
    );
    expect(resolved.fontSize).toBe(14);
    expect(resolved.lineHeight).toBe(1);
  });
});

describe("visibleProfiles", () => {
  it("drops hidden profiles and keeps stored order", () => {
    const settings = settingsWith([
      profile({ id: "b", name: "B" }),
      profile({ id: "a", name: "A", hidden: true }),
      profile({ id: "c", name: "C" }),
    ]);
    expect(visibleProfiles(settings).map((item) => item.id)).toEqual(["b", "c"]);
  });

  it("returns an empty list without settings", () => {
    expect(visibleProfiles(null)).toEqual([]);
    expect(visibleProfiles(undefined)).toEqual([]);
  });
});

describe("defaultProfile", () => {
  it("finds the profile named by defaultProfileId", () => {
    const settings = settingsWith([profile({ id: "p1" })], "p1");
    expect(defaultProfile(settings)?.id).toBe("p1");
  });

  it("returns null when unset, missing or there are no settings", () => {
    expect(defaultProfile(settingsWith([profile({ id: "p1" })]))).toBeNull();
    expect(defaultProfile(settingsWith([profile({ id: "p1" })], "gone"))).toBeNull();
    expect(defaultProfile(null)).toBeNull();
  });
});

describe("profileIconSource", () => {
  it("distinguishes the default terminal from Windows PowerShell and modern PowerShell", () => {
    expect(profileIconSource(null)).toBe(TERMINAL_ICONS.terminal);
    expect(profileIconSource(profile({ name: "Default" }))).toBe(TERMINAL_ICONS.terminal);
    expect(profileIconSource(profile({ name: "Windows PowerShell" }))).toBe(
      TERMINAL_ICONS.windowsPowerShell
    );
    expect(
      profileIconSource(
        profile({
          commandLine: String.raw`%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`,
        })
      )
    ).toBe(TERMINAL_ICONS.windowsPowerShell);
    expect(
      profileIconSource(
        profile({ commandLine: String.raw`"C:\Program Files\PowerShell\7\pwsh.exe" -NoLogo` })
      )
    ).toBe(TERMINAL_ICONS.pwsh);
    expect(profileIconSource(profile({ commandLine: "CMD.EXE" }))).toBe(TERMINAL_ICONS.cmd);
  });

  it("recognizes VS profiles from legacy names and from commands after renaming", () => {
    expect(profileIconSource(profile({ name: "Developer Command Prompt for VS 18" }))).toBe(
      TERMINAL_ICONS.vsCmd
    );
    expect(profileIconSource(profile({ name: "Developer PowerShell for VS 18" }))).toBe(
      TERMINAL_ICONS.vsPowerShell
    );
    expect(
      profileIconSource(profile({ commandLine: String.raw`cmd.exe /k "C:\VS\VsDevCmd.bat"` }))
    ).toBe(TERMINAL_ICONS.vsCmd);
    expect(
      profileIconSource(
        profile({ commandLine: String.raw`powershell.exe -File "C:\VS\Launch-VsDevShell.ps1"` })
      )
    ).toBe(TERMINAL_ICONS.vsPowerShell);
  });

  it.each(["🚀", "VS", "D:\\dev.png", TERMINAL_ICONS.windowsPowerShell])(
    "preserves explicit icon %s",
    (icon) => {
      expect(profileIconSource(profile({ name: "Developer Command Prompt for VS 18", icon }))).toBe(
        icon
      );
    }
  );
});

describe("profileTabLabel", () => {
  it("prefers the tab title, then the name, then the fallback", () => {
    expect(profileTabLabel(profile({ tabTitle: " Dev ", name: "Pwsh" }), "Terminal 1")).toBe("Dev");
    expect(profileTabLabel(profile({ tabTitle: "  ", name: "Pwsh" }), "Terminal 1")).toBe("Pwsh");
    expect(profileTabLabel(profile({ name: " " }), "Terminal 1")).toBe("Terminal 1");
    expect(profileTabLabel(null, "Terminal 1")).toBe("Terminal 1");
  });
});

describe("adaptImportedProfiles", () => {
  const imported = [
    profile({ id: "wt-1", name: "PowerShell", colorScheme: "one-half-dark" }),
    profile({ id: "wt-2", name: "Ubuntu", colorScheme: "campbell" }),
  ];

  it("clears imported colour schemes when the user follows the app theme", () => {
    const adapted = adaptImportedProfiles(imported, true);
    expect(adapted.map((item) => item.colorScheme)).toEqual(["", ""]);
    expect(adapted.map((item) => item.name)).toEqual(["PowerShell", "Ubuntu"]);
    expect(imported[0].colorScheme).toBe("one-half-dark");
  });

  it("keeps imported colour schemes when the user keeps the imported colours", () => {
    const kept = adaptImportedProfiles(imported, false);
    expect(kept).toBe(imported);
    expect(kept.map((item) => item.colorScheme)).toEqual(["one-half-dark", "campbell"]);
  });
});
