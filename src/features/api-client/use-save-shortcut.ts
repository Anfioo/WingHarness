import { useEffect } from "react";
import { useApiClient } from "./store";

/**
 * Window-level Ctrl/Cmd+S for the API client workspace: commits the workspace
 * tree to disk. Registered at the window so the shortcut works whichever pane
 * has focus (including the response viewer and the collection tree).
 */
export function useApiClientSaveShortcut(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "s" || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      const { dirty, saveLoading, saveWorkspace } = useApiClient.getState();
      if (dirty && !saveLoading) void saveWorkspace();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
