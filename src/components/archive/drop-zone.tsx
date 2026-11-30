// Drag-and-drop surface placeholder. F1 fills in the Tauri drag-drop handler;
// until then it renders its children unchanged so the page layout is intact.

import type { ReactNode } from "react";

export function ArchiveDropZone({ children }: { children?: ReactNode }) {
  return <>{children}</>;
}
