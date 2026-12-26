// Range switcher, manual refresh and the two destructive clear actions.
// Clearing always goes through the app's shared confirmation dialog.

import { useState } from "react";
import { RefreshCw, Trash2 } from "lucide-react";
import type { StatsRange } from "@/commands";
import { confirmDialog } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";

export type StatsToolbarProps = {
  range: StatsRange;
  refreshing: boolean;
  busy: boolean;
  onRangeChange: (range: StatsRange) => void;
  onRefresh: () => void;
  onClearToday: () => void;
  onClearAll: () => void;
};

const RANGES: readonly StatsRange[] = ["today", "7d", "month", "year"];

export function StatsToolbar({
  range,
  refreshing,
  busy,
  onRangeChange,
  onRefresh,
  onClearToday,
  onClearAll,
}: StatsToolbarProps): React.ReactElement {
  const { t } = useAppTranslation();
  const [confirming, setConfirming] = useState(false);

  const askClear = async (kind: "today" | "all") => {
    setConfirming(true);
    try {
      const ok = await confirmDialog({
        title: t(`keyboardView.clear.confirmTitle${kind === "today" ? "Today" : "All"}`),
        description: t(`keyboardView.clear.confirmBody${kind === "today" ? "Today" : "All"}`),
        confirmLabel: t(`keyboardView.clear.confirmAction${kind === "today" ? "Today" : "All"}`),
        destructive: true,
      });
      if (ok) {
        if (kind === "today") onClearToday();
        else onClearAll();
      }
    } finally {
      setConfirming(false);
    }
  };

  const clearDisabled = busy || confirming;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div
        role="group"
        aria-label={t("keyboardView.title")}
        className="bg-muted flex flex-wrap gap-1 rounded-lg p-1"
      >
        {RANGES.map((option) => (
          <Button
            key={option}
            type="button"
            size="sm"
            variant={range === option ? "default" : "ghost"}
            aria-pressed={range === option}
            onClick={() => onRangeChange(option)}
          >
            {t(`keyboardView.range.${option}`)}
          </Button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" disabled={refreshing} onClick={onRefresh}>
          <RefreshCw className={refreshing ? "animate-spin" : undefined} />
          {t("keyboardView.actions.refresh")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={clearDisabled}
          onClick={() => void askClear("today")}
        >
          <Trash2 />
          {t("keyboardView.actions.clearToday")}
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={clearDisabled}
          onClick={() => void askClear("all")}
        >
          <Trash2 />
          {t("keyboardView.actions.clearAll")}
        </Button>
      </div>
    </div>
  );
}
