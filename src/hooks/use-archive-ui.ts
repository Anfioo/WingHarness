// The archive page's dialog switches.
//
// One module-level zustand store, like the task store: the toolbar, the drop
// zone, the task cards and the dialog components mounted by the page shell are
// separate trees, so component-local state would make an "open" click invisible
// to the component that owns the surface.

import { useEffect } from "react";
import { create } from "zustand";

export type ArchiveUiState = {
  compressOpen: boolean;
  consoleOpen: boolean;
  compressPaths: string[];
  /** Number of open confirmation dialogs that block page-level drops. */
  overlayCount: number;
  openCompress(paths: string[]): void;
  closeCompress(): void;
  setConsoleOpen(open: boolean): void;
};

export const useArchiveUiStore = create<ArchiveUiState>((set) => ({
  compressOpen: false,
  consoleOpen: false,
  compressPaths: [],
  overlayCount: 0,

  openCompress: (paths) => set({ compressPaths: paths, compressOpen: true }),
  closeCompress: () => set({ compressOpen: false, compressPaths: [] }),
  setConsoleOpen: (open) => set({ consoleOpen: open }),
}));

/** The archive page's shared dialog switches. */
export function useArchiveUi(): ArchiveUiState {
  return useArchiveUiStore();
}

/** Register a local confirmation dialog as a blocking layer while it is open. */
export function useBlockingOverlay(open: boolean): void {
  useEffect(() => {
    if (!open) return;
    useArchiveUiStore.setState((state) => ({ overlayCount: state.overlayCount + 1 }));
    return () => {
      useArchiveUiStore.setState((state) => ({
        overlayCount: Math.max(0, state.overlayCount - 1),
      }));
    };
  }, [open]);
}
