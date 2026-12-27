// Calendar-filled trend chart: keystrokes as the primary series and mouse
// clicks as the secondary series, with a hover readout and peak/average summary.
// Drawn as SVG so it follows light/dark theme tokens without a canvas repaint.

import { useId, useMemo, useState } from "react";
import type { StatsRange, TrendPoint } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { formatThousands } from "@/lib/keyboard-view/format";

export type TrendChartProps = { range: StatsRange; trend: TrendPoint[] };

const VIEW_WIDTH = 1000;
const VIEW_HEIGHT = 220;
const PLOT_TOP = 12;
const PLOT_BOTTOM = 188;

const TITLE_KEY: Record<StatsRange, string> = {
  today: "keyboardView.trend.titleToday",
  "7d": "keyboardView.trend.title7d",
  month: "keyboardView.trend.titleMonth",
  year: "keyboardView.trend.titleYear",
};

/** Label a calendar bucket in the active language without hardcoding month names. */
function axisLabel(key: string, language: string, monthly: boolean): string {
  if (monthly) {
    const month = Number(key.slice(5, 7));
    if (Number.isInteger(month) && month >= 1 && month <= 12) {
      return new Intl.DateTimeFormat(language, { month: "short" }).format(
        new Date(Date.UTC(2024, month - 1, 1))
      );
    }
    return key;
  }
  const month = key.slice(5, 7);
  const day = key.slice(8, 10);
  return /^\d{2}$/.test(month) && /^\d{2}$/.test(day) ? `${month}-${day}` : key;
}

function linePath(points: { x: number; y: number }[]): string {
  if (points.length === 0) return "";
  return points
    .map((point, index) => `${index === 0 ? "M" : "L"} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`)
    .join(" ");
}

function areaPath(points: { x: number; y: number }[], baseline: number): string {
  if (points.length === 0) return "";
  const first = points[0];
  const last = points[points.length - 1];
  return `${linePath(points)} L ${last.x.toFixed(2)} ${baseline} L ${first.x.toFixed(2)} ${baseline} Z`;
}

export function TrendChart({ range, trend }: TrendChartProps): React.ReactElement {
  const { t, language } = useAppTranslation();
  const gradientId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const monthly = range === "year";
  const points = useMemo(
    () => trend.map((point) => ({ ...point, label: axisLabel(point.key, language, monthly) })),
    [trend, language, monthly]
  );

  const peak = points.reduce((max, point) => Math.max(max, point.keys), 0);
  // The daily average divides by the elapsed calendar days of the period, so
  // the year view's twelve monthly buckets are not diluted by future months.
  const averageDays = useMemo(() => {
    if (range !== "year") return Math.max(points.length, 1);
    const year = Number(points[0]?.key.slice(0, 4));
    if (!Number.isInteger(year) || year < 1970) return Math.max(points.length, 1);
    const now = new Date();
    const start = new Date(year, 0, 1).getTime();
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const elapsed = Math.floor((end - start) / 86_400_000) + 1;
    return Math.max(1, Math.min(elapsed, 366));
  }, [range, points]);
  const average = Math.round(points.reduce((sum, point) => sum + point.keys, 0) / averageDays);
  const ceiling = Math.max(1, ...points.map((point) => Math.max(point.keys, point.clicks)));
  const activeIndex = hoverIndex !== null && hoverIndex < points.length ? hoverIndex : null;
  const active = activeIndex !== null ? points[activeIndex] : null;

  const xAt = (index: number) =>
    points.length <= 1 ? VIEW_WIDTH / 2 : (index / (points.length - 1)) * VIEW_WIDTH;
  const yAt = (value: number) => PLOT_BOTTOM - (value / ceiling) * (PLOT_BOTTOM - PLOT_TOP);

  const keyCoords = points.map((point, index) => ({ x: xAt(index), y: yAt(point.keys) }));
  const clickCoords = points.map((point, index) => ({ x: xAt(index), y: yAt(point.clicks) }));
  const keyLine = linePath(keyCoords);
  const clickLine = linePath(clickCoords);
  const keyArea = areaPath(keyCoords, PLOT_BOTTOM);

  // Show at most 12 equally spaced labels so a 31-day month stays readable.
  const labelStep = Math.max(1, Math.ceil(points.length / 12));
  const labelIndices = points
    .map((_, index) => index)
    .filter((index) => index % labelStep === 0 || index === points.length - 1);

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (points.length === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const index = points.length <= 1 ? 0 : Math.round(ratio * (points.length - 1));
    setHoverIndex(index);
  };

  return (
    <section className="bg-card border-border flex flex-col gap-3 rounded-xl border p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t(TITLE_KEY[range])}</h2>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="bg-primary size-2 rounded-full" />
            {t("keyboardView.trend.keys")}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="bg-primary/40 size-2 rounded-full" />
            {t("keyboardView.trend.clicks")}
          </span>
          <span>
            {t("keyboardView.trend.peak")}: {formatThousands(peak)}
          </span>
          <span>
            {t("keyboardView.trend.average")}: {formatThousands(average)}
          </span>
        </div>
      </div>

      <div
        role="img"
        aria-label={`${t(TITLE_KEY[range])}: ${t("keyboardView.trend.keys")} ${formatThousands(peak)}, ${t("keyboardView.trend.average")} ${formatThousands(average)}`}
        className="bg-muted/20 relative h-48 w-full overflow-hidden rounded-lg border sm:h-56"
        onPointerMove={onPointerMove}
        onPointerLeave={() => setHoverIndex(null)}
      >
        <svg
          className="absolute inset-0 size-full"
          viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={`${gradientId}-keys`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.24" />
              <stop offset="100%" stopColor="var(--primary)" stopOpacity="0" />
            </linearGradient>
          </defs>

          {[0, 0.25, 0.5, 0.75, 1].map((fraction) => {
            const y = PLOT_TOP + fraction * (PLOT_BOTTOM - PLOT_TOP);
            return (
              <line
                key={fraction}
                x1="0"
                x2={VIEW_WIDTH}
                y1={y}
                y2={y}
                stroke="currentColor"
                className="text-border"
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />
            );
          })}

          {keyArea && <path d={keyArea} fill={`url(#${gradientId}-keys)`} />}
          {clickLine && (
            <path
              d={clickLine}
              fill="none"
              stroke="var(--primary)"
              strokeOpacity="0.45"
              strokeWidth="1.75"
              strokeDasharray="5 4"
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          )}
          {keyLine && (
            <path
              d={keyLine}
              fill="none"
              stroke="var(--primary)"
              strokeWidth="2.25"
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          )}

          {active && (
            <line
              x1={xAt(activeIndex ?? 0)}
              x2={xAt(activeIndex ?? 0)}
              y1={PLOT_TOP}
              y2={PLOT_BOTTOM}
              stroke="currentColor"
              className="text-muted-foreground"
              strokeWidth="1"
              strokeDasharray="4 4"
              vectorEffect="non-scaling-stroke"
            />
          )}
          {activeIndex !== null && keyCoords[activeIndex] && (
            <circle
              cx={keyCoords[activeIndex].x}
              cy={keyCoords[activeIndex].y}
              r="3.5"
              fill="var(--primary)"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>

        <div className="text-muted-foreground pointer-events-none absolute top-1.5 left-2 font-mono text-[11px] tabular-nums">
          {formatThousands(ceiling)}
        </div>

        <div className="text-muted-foreground pointer-events-none absolute right-2 bottom-1 left-2 flex justify-between font-mono text-[11px] tabular-nums">
          {labelIndices.map((index) => (
            <span key={index} className="truncate">
              {points[index].label}
            </span>
          ))}
        </div>

        {active && (
          <div
            className="bg-popover text-popover-foreground pointer-events-none absolute top-7 z-10 min-w-28 rounded-md border px-2 py-1.5 text-[11px] leading-relaxed shadow-md"
            style={{
              left: `${(xAt(activeIndex ?? 0) / VIEW_WIDTH) * 100}%`,
              transform:
                (activeIndex ?? 0) / Math.max(1, points.length - 1) > 0.6
                  ? "translateX(calc(-100% - 8px))"
                  : "translateX(8px)",
            }}
          >
            <div className="text-muted-foreground font-mono">{active.key}</div>
            <div className="flex items-center gap-1.5 font-mono tabular-nums">
              <span aria-hidden="true" className="bg-primary size-2 rounded-full" />
              <span>
                {t("keyboardView.trend.keys")}: {formatThousands(active.keys)}
              </span>
            </div>
            <div className="flex items-center gap-1.5 font-mono tabular-nums">
              <span aria-hidden="true" className="bg-primary/40 size-2 rounded-full" />
              <span>
                {t("keyboardView.trend.clicks")}: {formatThousands(active.clicks)}
              </span>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
