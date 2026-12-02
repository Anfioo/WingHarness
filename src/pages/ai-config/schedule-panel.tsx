import { useAppTranslation } from "@/hooks/use-app-translation";

/**
 * Placeholder for the W2 schedule panel. F2 replaces this file with the
 * enable switch, the interval and the last-sync record.
 */
export function SchedulePanel() {
  const { t } = useAppTranslation();

  return (
    <section className="border-border bg-card shadow-soft rounded-lg border p-4">
      <h2 className="text-sm font-medium">{t("agent-sync.schedule.title")}</h2>
      <p className="text-muted-foreground mt-1 text-sm">{t("agent-sync.schedule.placeholder")}</p>
    </section>
  );
}
