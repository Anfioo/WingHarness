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
