// The archive page's dialog and panel switches. Local UI state only.

import { useCallback, useState } from "react";

export type ArchiveUiState = {
  compressOpen: boolean;
  settingsOpen: boolean;
  consoleOpen: boolean;
  compressPaths: string[];
  openCompress(paths: string[]): void;
  closeCompress(): void;
  setSettingsOpen(open: boolean): void;
  setConsoleOpen(open: boolean): void;
};

export function useArchiveUi(): ArchiveUiState {
  const [compressOpen, setCompressOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [compressPaths, setCompressPaths] = useState<string[]>([]);

  const openCompress = useCallback((paths: string[]) => {
    setCompressPaths(paths);
    setCompressOpen(true);
  }, []);

  const closeCompress = useCallback(() => {
    setCompressOpen(false);
    setCompressPaths([]);
  }, []);

  return {
    compressOpen,
    settingsOpen,
    consoleOpen,
    compressPaths,
    openCompress,
    closeCompress,
    setSettingsOpen,
    setConsoleOpen,
  };
}
