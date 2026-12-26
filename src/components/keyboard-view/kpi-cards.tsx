// The four summary cards: all-time keystrokes, period keystrokes, mouse clicks
// with a left/right proportion bar, and pointer travel plus scroll count.

import { Keyboard, Mouse, MousePointerClick, Route } from "lucide-react";
import type { DailyStats, StatsRange } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { formatMouseMeters, formatThousands } from "@/lib/keyboard-view/format";

export type KpiCardsProps = {
  range: StatsRange;
  today: DailyStats;
  period: DailyStats;
  totalKeys: number;
};

const PERIOD_TITLE_KEY: Record<StatsRange, string> = {
  today: "keyboardView.kpi.periodToday",
  "7d": "keyboardView.kpi.period7d",
  month: "keyboardView.kpi.periodMonth",
  year: "keyboardView.kpi.periodYear",
};

type CardProps = {
  title: string;
  hint: string;
  icon: typeof Keyboard;
  children: React.ReactNode;
};

function KpiCard({ title, hint, icon: Icon, children }: CardProps) {
  return (
    <div className="bg-card border-border flex min-w-0 flex-col gap-2 rounded-xl border p-4 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground truncate text-xs font-medium">{title}</span>
        <Icon className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
      </div>
      {children}
      <p className="text-muted-foreground text-xs">{hint}</p>
    </div>
  );
}

export function KpiCards({ range, today, period, totalKeys }: KpiCardsProps): React.ReactElement {
  const { t } = useAppTranslation();
  void today;

  const left = period.leftClicks;
  const right = period.rightClicks;
  const totalClicks = left + right;
  const leftShare = totalClicks > 0 ? (left / totalClicks) * 100 : 50;
  const meters = formatMouseMeters(period.mouseDistance);
  const pixelCount = formatThousands(Math.round(period.mouseDistance));
  const scrollCount = formatThousands(period.scrolls);

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <KpiCard
        title={t("keyboardView.kpi.allTime")}
        hint={t("keyboardView.kpi.allTimeHint")}
        icon={Keyboard}
      >
        <span className="text-2xl font-semibold tabular-nums">{formatThousands(totalKeys)}</span>
      </KpiCard>

      <KpiCard
        title={t(PERIOD_TITLE_KEY[range])}
        hint={t("keyboardView.kpi.periodHint")}
        icon={Keyboard}
      >
        <span className="text-2xl font-semibold tabular-nums">
          {formatThousands(period.totalKeys)}
        </span>
      </KpiCard>

      <KpiCard
        title={t("keyboardView.kpi.mouseClicks")}
        hint={t("keyboardView.kpi.mouseClicksHint")}
        icon={MousePointerClick}
      >
        <span className="text-2xl font-semibold tabular-nums">{formatThousands(totalClicks)}</span>
        <div
          className="bg-muted flex h-1.5 w-full overflow-hidden rounded-full"
          role="img"
          aria-label={`${t("keyboardView.kpi.leftClicks")} ${formatThousands(left)}, ${t("keyboardView.kpi.rightClicks")} ${formatThousands(right)}`}
        >
          <div
            className="bg-primary h-full"
            style={{ width: `${totalClicks > 0 ? leftShare : 0}%` }}
          />
          <div
            className="bg-primary/40 h-full"
            style={{ width: `${totalClicks > 0 ? 100 - leftShare : 0}%` }}
          />
        </div>
        <div className="text-muted-foreground flex flex-wrap justify-between gap-2 text-[11px] tabular-nums">
          <span>
            {t("keyboardView.kpi.leftClicks")}: {formatThousands(left)}
          </span>
          <span>
            {t("keyboardView.kpi.rightClicks")}: {formatThousands(right)}
          </span>
        </div>
      </KpiCard>

      <KpiCard
        title={t("keyboardView.kpi.mouseDistance")}
        hint={t("keyboardView.kpi.mouseDistanceHint")}
        icon={Route}
      >
        <span className="text-2xl font-semibold tabular-nums">
          {t("keyboardView.kpi.mouseDistanceValue", { value: meters })}
        </span>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] tabular-nums">
          <span className="inline-flex items-center gap-1">
            <Mouse className="size-3" aria-hidden="true" />
            {pixelCount} px
          </span>
          <span>{t("keyboardView.kpi.mouseDistanceHintValue", { count: scrollCount })}</span>
        </div>
      </KpiCard>
    </div>
  );
}
