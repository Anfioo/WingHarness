import type { TerminalAppearancePrefs, TerminalProfile } from "@/commands";
import { useTerminalTheme, XtermHost } from "@/components/terminal/xterm-host";
import { resolveTerminalAppearance } from "@/lib/terminal/profiles";
import { schemeTheme } from "@/lib/terminal/schemes";

/**
 * Static sample drawn in the profile's effective look: bold text, a prompt,
 * a change line and both rows of the 16-colour palette.
 */
const SAMPLE = [
  "\x1b[1mWindows PowerShell\x1b[0m",
  "\x1b[90mCopyright (C) Microsoft Corporation. All rights reserved.\x1b[0m",
  "",
  "\x1b[32mPS C:\\Users\\demo>\x1b[0m git status",
  "On branch \x1b[1mmain\x1b[0m — \x1b[31mmodified:\x1b[0m src/App.tsx",
  "",
  "\x1b[30m██\x1b[31m██\x1b[32m██\x1b[33m██\x1b[34m██\x1b[35m██\x1b[36m██\x1b[37m██\x1b[0m",
  "\x1b[90m██\x1b[91m██\x1b[92m██\x1b[93m██\x1b[94m██\x1b[95m██\x1b[96m██\x1b[97m██\x1b[0m",
  "",
  "\x1b[32mPS C:\\Users\\demo>\x1b[0m ",
].join("\r\n");

/** Live read-only terminal sample for the profile editor window. */
export function ProfilePreview({
  profile,
  prefs,
}: {
  profile: TerminalProfile;
  prefs: TerminalAppearancePrefs;
}) {
  const appTheme = useTerminalTheme();
  const theme = (profile.colorScheme ? schemeTheme(profile.colorScheme) : null) ?? appTheme;
  const appearance = resolveTerminalAppearance(prefs, profile);
  // The sample is not an input; keep the cursor from painting over it.
  const previewTheme = { ...theme, cursor: theme.background ?? theme.foreground };

  return (
    <XtermHost
      readOnly
      theme={previewTheme}
      fontFamily={appearance.fontFamily}
      fallbackFontFamily={appearance.fallbackFontFamily}
      fontSize={appearance.fontSize}
      lineHeight={appearance.lineHeight}
      columnWidth={appearance.columnWidth}
      fontWeight={appearance.fontWeight}
      fontWeightBold={appearance.fontWeightBold}
      tabStopWidth={prefs.tabStopWidth}
      scrollback={0}
      active
      focusOnActivate={false}
      expose={(handle) => {
        handle?.write(SAMPLE);
      }}
    />
  );
}
