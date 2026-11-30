// The startup partition of the Settings window.
//
// A0 skeleton: the header, the loading state and the load-failure state. F1
// replaces the body with the application switches, the module rows, the plugin
// list and the last-run panel, and consumes the same `useAutostart` hook.

import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAutostart } from "@/hooks/use-autostart";

export function AutostartSection() {
  const { t } = useAppTranslation();
  const { loading, loadError, reload } = useAutostart();

  const header = (
    <div>
      <h2 className="text-lg font-semibold">{t("autostart.title")}</h2>
      <p className="text-muted-foreground mt-1 text-sm">{t("autostart.description")}</p>
    </div>
  );

  if (loading) {
    return (
      <div className="space-y-6">
        {header}
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="space-y-4">
        {header}
        <div
          role="alert"
          className="border-destructive/40 bg-destructive/5 text-destructive flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 text-sm"
        >
          <span className="min-w-0 flex-1">{t("autostart.loadFailed")}</span>
          <Button variant="outline" size="sm" onClick={reload}>
            <RefreshCw />
            {t("autostart.retry")}
          </Button>
        </div>
      </div>
    );
  }

  return <div className="space-y-6">{header}</div>;
}
