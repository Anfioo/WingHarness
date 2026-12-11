import { useAppTranslation } from "@/hooks/use-app-translation";

/**
 * The local-app view: a grid of `.exe` / `.lnk` shortcuts.
 *
 * A0 builds only this compilable placeholder; F2 (W2) replaces the file whole.
 * It takes no props — the view loads its own data.
 */
export default function AppsView() {
  const { t } = useAppTranslation();

  return (
    <div className="text-muted-foreground flex h-full items-center justify-center text-sm">
      {t("browser.views.apps")}
    </div>
  );
}
