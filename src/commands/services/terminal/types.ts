export interface TerminalAppearancePrefs {
  fontFamily: string;
  fallbackFontFamily: string;
  fontSize: number;
  lineHeight: number;
  columnWidth: number;
  fontWeight: number;
  fontWeightBold: number;
  tabStopWidth: number;
  autoWrap: boolean;
  highlightCurrentLine: boolean;
}

export interface TerminalProfile {
  id: string;
  name: string;
  commandLine: string;
  startingDirectory: string;
  icon: string;
  tabTitle: string;
  tabColor: string;
  hidden: boolean;
  colorScheme: string;
  fontFamily: string | null;
  fallbackFontFamily: string | null;
  fontSize: number | null;
  lineHeight: number | null;
  columnWidth: number | null;
  fontWeight: number | null;
  fontWeightBold: number | null;
}

export interface TerminalSettings {
  appearance: TerminalAppearancePrefs;
  profiles: TerminalProfile[];
  defaultProfileId: string;
}

export interface TerminalWindowsImport {
  source: string;
  profiles: TerminalProfile[];
}
