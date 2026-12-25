import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { CONFIG_CHANGED_EVENT, getConfig } from "@/commands";

/**
 * Whether the app's sidebars draw their scrollbars. Both the main window's
 * sidebar and the settings window's navigation column follow `config.json`,
 * so a save in the settings window updates them without a reload.
 */
export function useSidebarScrollbar(): boolean {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => {
      getConfig()
        .then((next) => {
          if (alive) setVisible(next.config.sidebarScrollbar);
        })
        .catch((error: unknown) => {
          console.error("Failed to load the sidebar scrollbar setting:", error);
        });
    };
    load();
    const unlisten = listen(CONFIG_CHANGED_EVENT, load);
    return () => {
      alive = false;
      unlisten.then((fn) => fn());
    };
  }, []);

  return visible;
}
