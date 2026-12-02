import { useAppTranslation } from "@/hooks/use-app-translation";

/**
 * Placeholder for the W2 install panel. F2 replaces this file with the asset
 * selection, the target-agent set and the install/uninstall flow.
 */
export function InstallPanel() {
  const { t } = useAppTranslation();

  return (
    <section className="border-border bg-card shadow-soft rounded-lg border p-4">
      <h2 className="text-sm font-medium">{t("agent-sync.install.title")}</h2>
      <p className="text-muted-foreground mt-1 text-sm">{t("agent-sync.install.placeholder")}</p>
    </section>
  );
}
