import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { mdLaunchDrain } from "@/commands";
import { TitleBar } from "@/components/title-bar";
import { WindowFrame } from "@/components/window-frame";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { mdFilePathFromSearch, mdLaunchHandler } from "@/lib/md-file-window";
import { MdEditorView } from "./index";
import { useMdEditorStore } from "./store";

/** The standalone window a registered `.md` file opens in. */
export default function MdFileWindow() {
  const { t } = useAppTranslation();
  useEffect(() => {
    const store = useMdEditorStore.getState();
    const appWindow = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void store.loadSettings().then(async () => {
      if (disposed) return;
      if (appWindow.label !== "md-file-shared") {
        const path = mdFilePathFromSearch(window.location.search);
        if (path) await store.openFile(path);
        return;
      }

      const launch = mdLaunchHandler(mdLaunchDrain, store.openFile);
      // Subscribe before draining: paths forwarded before this point are queued.
      const off = await appWindow.listen("md-file:launch", launch);
      if (disposed) return off();
      unlisten = off;
      await launch();
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  const activeName = useMdEditorStore(
    (state) => state.tabs.find((tab) => tab.id === state.activeId)?.name ?? null
  );

  return (
    <WindowFrame
      titleBar={<TitleBar title={activeName ?? t("mdEditor.title")} showPin showMaximize />}
      contentClassName="flex flex-1 flex-col overflow-hidden"
    >
      <MdEditorView standalone />
    </WindowFrame>
  );
}
