import { TitleBar } from "@/components/title-bar";
import { WindowFrame } from "@/components/window-frame";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { VaultPage } from "./vault-page";

/** The standalone vault window; the page reads `?focus=` for entry focus. */
export default function VaultWindow() {
  const { t } = useAppTranslation();

  return (
    <WindowFrame
      titleBar={<TitleBar title={t("vault.title")} showPin closeOnEscape={false} />}
      contentClassName="flex flex-1 flex-col overflow-hidden"
    >
      <div className="min-h-0 flex-1 p-6">
        <VaultPage />
      </div>
    </WindowFrame>
  );
}
