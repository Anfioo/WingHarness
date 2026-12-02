import { useAppTranslation } from "@/hooks/use-app-translation";

/**
 * Placeholder for the W1 global tab. F1 replaces this file with the repository
 * card, the scan/publish actions and the asset list.
 */
export function GlobalTab() {
  const { t } = useAppTranslation();

  return (
    <section className="border-border bg-card shadow-soft rounded-lg border p-4">
      <h2 className="text-sm font-medium">{t("agent-sync.assets.title")}</h2>
      <p className="text-muted-foreground mt-1 text-sm">{t("agent-sync.global.placeholder")}</p>
    </section>
  );
}
