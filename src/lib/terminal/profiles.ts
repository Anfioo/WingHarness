import type {
  TerminalAppearancePrefs,
  TerminalProfile,
  TerminalSettings,
} from "@/commands/services/terminal/types";

export type TerminalAppearance = {
  fontFamily: string;
  fallbackFontFamily: string;
  fontSize: number;
  lineHeight: number;
  columnWidth: number;
  fontWeight: number;
  fontWeightBold: number;
};

function pickString(profileValue: string | null, fallback: string): string {
  const trimmed = profileValue?.trim();
  return trimmed ? trimmed : fallback;
}

function pickNumber(profileValue: number | null, fallback: number): number {
  return profileValue !== null && Number.isFinite(profileValue) ? profileValue : fallback;
}

/** Profile fields override global prefs; null/blank falls back to global. */
export function resolveTerminalAppearance(
  appearance: TerminalAppearancePrefs,
  profile: TerminalProfile | null
): TerminalAppearance {
  if (!profile) {
    return {
      fontFamily: appearance.fontFamily,
      fallbackFontFamily: appearance.fallbackFontFamily,
      fontSize: appearance.fontSize,
      lineHeight: appearance.lineHeight,
      columnWidth: appearance.columnWidth,
      fontWeight: appearance.fontWeight,
      fontWeightBold: appearance.fontWeightBold,
    };
  }
  return {
    fontFamily: pickString(profile.fontFamily, appearance.fontFamily),
    fallbackFontFamily: pickString(profile.fallbackFontFamily, appearance.fallbackFontFamily),
    fontSize: pickNumber(profile.fontSize, appearance.fontSize),
    lineHeight: pickNumber(profile.lineHeight, appearance.lineHeight),
    columnWidth: pickNumber(profile.columnWidth, appearance.columnWidth),
    fontWeight: pickNumber(profile.fontWeight, appearance.fontWeight),
    fontWeightBold: pickNumber(profile.fontWeightBold, appearance.fontWeightBold),
  };
}

/** Profiles not marked hidden, in stored order. */
export function visibleProfiles(settings: TerminalSettings | null | undefined): TerminalProfile[] {
  if (!settings) return [];
  return settings.profiles.filter((profile) => !profile.hidden);
}

/** The profile whose id equals defaultProfileId, or null. */
export function defaultProfile(
  settings: TerminalSettings | null | undefined
): TerminalProfile | null {
  if (!settings || !settings.defaultProfileId) return null;
  return settings.profiles.find((profile) => profile.id === settings.defaultProfileId) ?? null;
}

const PROFILE_ICONS = "ms-appx:///ProfileIcons/";

export const TERMINAL_ICONS = {
  terminal: "ms-appx:///Images/Square44x44Logo.png",
  windowsPowerShell: `${PROFILE_ICONS}{61c54bbd-c2c6-5271-96e7-009a87ff44bf}.png`,
  cmd: `${PROFILE_ICONS}{0caa0dad-35be-5f56-a8ff-afceeeaa6101}.png`,
  pwsh: `${PROFILE_ICONS}pwsh.png`,
  vsCmd: `${PROFILE_ICONS}vs-cmd.png`,
  vsPowerShell: `${PROFILE_ICONS}vs-powershell.png`,
} as const;

/** Older imports had no icon or command line for dynamic VS profiles. */
export function profileIconSource(profile?: TerminalProfile | null): string {
  if (!profile) return TERMINAL_ICONS.terminal;
  const icon = profile.icon.trim();
  if (icon) return icon;

  const command = profile.commandLine.trim();
  const name = profile.name.trim();
  if (
    /\b(?:VsDevCmd|LaunchDevCmd)\.bat\b/i.test(command) ||
    /^Developer Command Prompt for VS\b/i.test(name)
  ) {
    return TERMINAL_ICONS.vsCmd;
  }
  if (
    /\b(?:Launch-VsDevShell\.ps1|Enter-VsDevShell)\b/i.test(command) ||
    /^Developer PowerShell for VS\b/i.test(name)
  ) {
    return TERMINAL_ICONS.vsPowerShell;
  }
  const program = command.match(/^"([^"]+)"/)?.[1] ?? command.split(/\s+/, 1)[0];
  const shell = program
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.exe$/i, "")
    .toLowerCase();
  if (shell === "cmd") return TERMINAL_ICONS.cmd;
  if (shell === "pwsh" || (!shell && /^(?:pwsh|PowerShell 7)\b/i.test(name)))
    return TERMINAL_ICONS.pwsh;
  if (shell === "powershell" || (!shell && /^(?:Windows )?PowerShell$/i.test(name)))
    return TERMINAL_ICONS.windowsPowerShell;
  return TERMINAL_ICONS.terminal;
}

/** profile.tabTitle, else profile.name, else the caller's fallback label. */
export function profileTabLabel(profile: TerminalProfile | null, fallback: string): string {
  if (!profile) return fallback;
  const title = profile.tabTitle.trim();
  if (title) return title;
  const name = profile.name.trim();
  if (name) return name;
  return fallback;
}

/**
 * Applies the import dialog's theme choice: imported Windows Terminal schemes
 * bring a fixed dark background, so "follow the app theme" clears them.
 */
export function adaptImportedProfiles(
  profiles: TerminalProfile[],
  followAppTheme: boolean
): TerminalProfile[] {
  if (!followAppTheme) return profiles;
  return profiles.map((profile) => ({ ...profile, colorScheme: "" }));
}
