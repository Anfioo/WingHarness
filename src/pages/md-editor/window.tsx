import { useMemo } from "react";
import { TitleBar } from "@/components/title-bar";
import { WindowFrame } from "@/components/window-frame";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { mdFilePathFromSearch } from "@/lib/md-file-window";
import { MdEditorView } from "./index";
import { useMdEditorStore } from "./store";

/** The standalone window a registered `.md` file opens in. */
export default function MdFileWindow() {
  const { t } = useAppTranslation();
  const path = useMemo(() => mdFilePathFromSearch(window.location.search), []);
  const activeName = useMdEditorStore(
    (state) => state.tabs.find((tab) => tab.id === state.activeId)?.name ?? null
  );

  return (
    <WindowFrame
      titleBar={<TitleBar title={activeName ?? t("mdEditor.title")} showPin showMaximize />}
      contentClassName="flex flex-1 flex-col overflow-hidden"
    >
      <MdEditorView standalonePath={path} />
    </WindowFrame>
  );
}
