import { AlertTriangle } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { KeyDetailBar } from "@/components/keyboard-view/key-detail-bar";
import { KeyboardHeatmap } from "@/components/keyboard-view/keyboard-heatmap";
import { KpiCards } from "@/components/keyboard-view/kpi-cards";
import { PolicyBar } from "@/components/keyboard-view/policy-bar";
import { StatsToolbar } from "@/components/keyboard-view/stats-toolbar";
import { TopKeys } from "@/components/keyboard-view/top-keys";
import { TrendChart } from "@/components/keyboard-view/trend-chart";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useKeyboardView } from "@/hooks/use-keyboard-view";

/** Page shell for `/keyboard-view`; F1/F2 fill the eight child components. */
export default function KeyboardViewPage() {
  const { t } = useAppTranslation();
  const page = useKeyboardView();
  const snapshot = page.snapshot;

  return (
    <AppShell>
      <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col gap-4">
        <header className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold">{t("keyboardView.title")}</h1>
          <p className="text-muted-foreground text-sm">{t("keyboardView.subtitle")}</p>
        </header>

        <StatsToolbar
          range={page.range}
          refreshing={page.refreshing}
          busy={page.busy}
          onRangeChange={(range) => {
            page.setRange(range);
            page.setSelectedVk(null);
          }}
          onRefresh={() => void page.refresh()}
          onClearToday={() => void page.clearToday()}
          onClearAll={() => void page.clearAll()}
        />

        {page.errorKey && (
          <div
            role="alert"
            className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm"
          >
            <AlertTriangle className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">{t(page.errorKey)}</span>
            <Button variant="outline" size="sm" onClick={() => void page.refresh()}>
              {t("keyboardView.common.retry")}
            </Button>
          </div>
        )}

        {snapshot === null && page.loading && (
          <div role="status" className="text-muted-foreground py-16 text-center text-sm">
            {t("keyboardView.common.loading")}
          </div>
        )}

        {snapshot && (
          <>
            <PolicyBar
              settings={snapshot.settings}
              collection={snapshot.collection}
              busy={page.busy}
              onUpdate={page.updateSettings}
            />
            <KpiCards
              range={page.range}
              today={snapshot.today}
              period={snapshot.period}
              totalKeys={snapshot.totalKeys}
            />
            <KeyboardHeatmap
              keyMap={snapshot.period.keyMap}
              layout={snapshot.settings.keyboardLayout}
              palette={snapshot.settings.heatmapPalette}
              lockStates={snapshot.lockStates}
              pressedVks={page.pressedVks}
              selectedVk={page.selectedVk}
              onSelectVk={page.setSelectedVk}
              onLayoutChange={(keyboardLayout) => void page.updateSettings({ keyboardLayout })}
              onPaletteChange={(heatmapPalette) => void page.updateSettings({ heatmapPalette })}
            />
            <TopKeys
              keyMap={snapshot.period.keyMap}
              selectedVk={page.selectedVk}
              onSelectVk={page.setSelectedVk}
            />
            <KeyDetailBar
              keyMap={snapshot.period.keyMap}
              selectedVk={page.selectedVk}
              periodTotalKeys={snapshot.period.totalKeys}
              onClearSelection={() => page.setSelectedVk(null)}
            />
            <TrendChart range={page.range} trend={snapshot.trend} />
          </>
        )}
      </div>
    </AppShell>
  );
}
