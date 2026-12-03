// The archive page's dialog switches.
//
// One module-level zustand store, like the task store: the toolbar, the drop
// zone, the task cards and the dialog components mounted by the page shell are
// separate trees, so component-local state would make an "open" click invisible
// to the component that owns the surface.

import { create } from "zustand";

export type ArchiveUiState = {
  compressOpen: boolean;
  consoleOpen: boolean;
  compressPaths: string[];
  openCompress(paths: string[]): void;
  closeCompress(): void;
  setConsoleOpen(open: boolean): void;
};

export const useArchiveUiStore = create<ArchiveUiState>((set) => ({
  compressOpen: false,
  consoleOpen: false,
  compressPaths: [],

  openCompress: (paths) => set({ compressPaths: paths, compressOpen: true }),
  closeCompress: () => set({ compressOpen: false, compressPaths: [] }),
  setConsoleOpen: (open) => set({ consoleOpen: open }),
}));

/** The archive page's shared dialog switches. */
export function useArchiveUi(): ArchiveUiState {
  return useArchiveUiStore();
}
