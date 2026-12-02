import { useAppTranslation } from "@/hooks/use-app-translation";

/**
 * Placeholder for the check report tab. F1 replaces this file with the
 * blocked/warning/ignored report.
 */
export function CheckTab() {
  const { t } = useAppTranslation();

  return (
    <section className="border-border bg-card shadow-soft rounded-lg border p-4">
      <h2 className="text-sm font-medium">{t("agent-sync.check.title")}</h2>
      <p className="text-muted-foreground mt-1 text-sm">{t("agent-sync.check.empty")}</p>
    </section>
  );
}
