// The archive page's dialog and panel switches.
//
// One module-level zustand store, like the task store: the toolbar, the drop
// zone, the task cards and the panel/dialog components mounted by the page
// shell are separate trees, so component-local state would make an "open"
// click invisible to the component that owns the surface.

import { create } from "zustand";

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

export const useArchiveUiStore = create<ArchiveUiState>((set) => ({
  compressOpen: false,
  settingsOpen: false,
  consoleOpen: false,
  compressPaths: [],

  openCompress: (paths) => set({ compressPaths: paths, compressOpen: true }),
  closeCompress: () => set({ compressOpen: false, compressPaths: [] }),
  setSettingsOpen: (open) => set({ settingsOpen: open }),
  setConsoleOpen: (open) => set({ consoleOpen: open }),
}));

/** The archive page's shared dialog and panel switches. */
export function useArchiveUi(): ArchiveUiState {
  return useArchiveUiStore();
}
