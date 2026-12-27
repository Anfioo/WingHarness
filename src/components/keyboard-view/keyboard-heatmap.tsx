import type { HeatmapPalette, KeyboardLayout, KeyboardLockStates } from "@/commands";
import {
  keycapClusters,
  type KeyCapSpec,
  type KeyRole,
} from "@/components/keyboard-view/keycap-specs";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { formatCompactCount } from "@/lib/keyboard-view/format";
import { cn } from "@/lib/utils";

export type KeyboardHeatmapProps = {
  keyMap: Record<string, number>;
  layout: KeyboardLayout;
  palette: HeatmapPalette;
  lockStates: KeyboardLockStates;
  selectedVk: number | null;
  onSelectVk: (vk: number | null) => void;
  onLayoutChange: (layout: KeyboardLayout) => void;
  onPaletteChange: (palette: HeatmapPalette) => void;
};

const LAYOUTS: KeyboardLayout[] = ["104", "87", "60"];
const PALETTES: HeatmapPalette[] = ["theme", "nebula", "thermal"];

type CapColors = { background: string; border: string; color: string; subColor: string };

// Explicit light/dark ramps keep every palette readable under either app theme.
const PALETTE_COLORS: Record<
  HeatmapPalette,
  {
    dark: Record<KeyRole | 1 | 2 | 3 | 4, CapColors>;
    light: Record<KeyRole | 1 | 2 | 3 | 4, CapColors>;
  }
> = {
  theme: {
    light: {
      alpha: { background: "#ffffff", border: "#dce0e8", color: "#3f4452", subColor: "#8890a0" },
      modifier: { background: "#eff1f6", border: "#d5dbe6", color: "#555c6e", subColor: "#848c9d" },
      1: { background: "#dbeafe", border: "#93c5fd", color: "#1e3a8a", subColor: "#1d4ed8" },
      2: { background: "#93c5fd", border: "#60a5fa", color: "#0f2d5c", subColor: "#1d4ed8" },
      3: { background: "#3b82f6", border: "#2563eb", color: "#ffffff", subColor: "#dbeafe" },
      4: { background: "#1d4ed8", border: "#1e40af", color: "#ffffff", subColor: "#bfdbfe" },
    },
    dark: {
      alpha: { background: "#2b303d", border: "#3a4050", color: "#d4d8e4", subColor: "#8b93a7" },
      modifier: { background: "#222631", border: "#303646", color: "#9ba3b6", subColor: "#737b8e" },
      1: { background: "#1e3a5f", border: "#3b6ea5", color: "#dbeafe", subColor: "#93c5fd" },
      2: { background: "#2563eb", border: "#60a5fa", color: "#eff6ff", subColor: "#bfdbfe" },
      3: { background: "#38bdf8", border: "#7dd3fc", color: "#082f49", subColor: "#075985" },
      4: { background: "#67e8f9", border: "#a5f3fc", color: "#083344", subColor: "#155e75" },
    },
  },
  nebula: {
    light: {
      alpha: { background: "#ffffff", border: "#dce0e8", color: "#3f4452", subColor: "#8890a0" },
      modifier: { background: "#eff1f6", border: "#d5dbe6", color: "#555c6e", subColor: "#848c9d" },
      1: { background: "#e9d5ff", border: "#c084fc", color: "#581c87", subColor: "#7e22ce" },
      2: { background: "#c084fc", border: "#a855f7", color: "#ffffff", subColor: "#f3e8ff" },
      3: { background: "#9333ea", border: "#7e22ce", color: "#ffffff", subColor: "#f5d0fe" },
      4: { background: "#db2777", border: "#be185d", color: "#ffffff", subColor: "#fce7f3" },
    },
    dark: {
      alpha: { background: "#2b303d", border: "#3a4050", color: "#d4d8e4", subColor: "#8b93a7" },
      modifier: { background: "#222631", border: "#303646", color: "#9ba3b6", subColor: "#737b8e" },
      1: { background: "#352b5c", border: "#5b479c", color: "#e9d5ff", subColor: "#c4b5fd" },
      2: { background: "#6b21a8", border: "#a855f7", color: "#faf5ff", subColor: "#e9d5ff" },
      3: { background: "#c026d3", border: "#e879f9", color: "#ffffff", subColor: "#fae8ff" },
      4: { background: "#f43f5e", border: "#fb7185", color: "#ffffff", subColor: "#ffe4e6" },
    },
  },
  thermal: {
    light: {
      alpha: { background: "#ffffff", border: "#dce0e8", color: "#3f4452", subColor: "#8890a0" },
      modifier: { background: "#eff1f6", border: "#d5dbe6", color: "#555c6e", subColor: "#848c9d" },
      1: { background: "#d1fae5", border: "#6ee7b7", color: "#065f46", subColor: "#047857" },
      2: { background: "#fde68a", border: "#fbbf24", color: "#78350f", subColor: "#b45309" },
      3: { background: "#fb923c", border: "#f97316", color: "#ffffff", subColor: "#ffedd5" },
      4: { background: "#dc2626", border: "#b91c1c", color: "#ffffff", subColor: "#fee2e2" },
    },
    dark: {
      alpha: { background: "#2b303d", border: "#3a4050", color: "#d4d8e4", subColor: "#8b93a7" },
      modifier: { background: "#222631", border: "#303646", color: "#9ba3b6", subColor: "#737b8e" },
      1: { background: "#155e75", border: "#22d3ee", color: "#ecfeff", subColor: "#a5f3fc" },
      2: { background: "#15803d", border: "#4ade80", color: "#f0fdf4", subColor: "#bbf7d0" },
      3: { background: "#d97706", border: "#fbbf24", color: "#ffffff", subColor: "#fef3c7" },
      4: { background: "#dc2626", border: "#f87171", color: "#ffffff", subColor: "#fee2e2" },
    },
  },
};

function countForSpec(spec: KeyCapSpec, keyMap: Record<string, number>): number {
  return spec.vks.reduce((sum, vk) => sum + (keyMap[String(vk)] ?? 0), 0);
}

function heatTier(count: number, maxCount: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0 || maxCount <= 0) return 0;
  const intensity = Math.pow(Math.min(count / maxCount, 1), 0.48);
  if (intensity < 0.3) return 1;
  if (intensity < 0.58) return 2;
  if (intensity < 0.84) return 3;
  return 4;
}

function LockLamp({ label, active }: { label: string; active: boolean }) {
  return (
    <span
      aria-label={label}
      aria-pressed={active}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium",
        active
          ? "border-primary/50 bg-primary/15 text-foreground"
          : "border-border bg-muted/40 text-muted-foreground"
      )}
    >
      <span
        aria-hidden="true"
        className={cn("size-1.5 rounded-full", active ? "bg-primary" : "bg-muted-foreground/40")}
      />
      {label}
    </span>
  );
}

export function KeyboardHeatmap({
  keyMap,
  layout,
  palette,
  lockStates,
  selectedVk,
  onSelectVk,
  onLayoutChange,
  onPaletteChange,
}: KeyboardHeatmapProps): React.ReactElement {
  const { t } = useAppTranslation();
  const clusters = keycapClusters(layout);
  const specs = clusters.flatMap((cluster) => cluster.rows.flatMap((row) => row.caps));
  const maxCount = Math.max(0, ...specs.map((spec) => countForSpec(spec, keyMap)));
  const dark =
    typeof document !== "undefined" && document.documentElement.classList.contains("dark");
  const colors = PALETTE_COLORS[palette][dark ? "dark" : "light"];

  const locks = [
    { label: t("keyboardView.heatmap.lockCaps"), active: lockStates.capsLock },
    { label: t("keyboardView.heatmap.lockNum"), active: lockStates.numLock },
    { label: t("keyboardView.heatmap.lockScroll"), active: lockStates.scrollLock },
  ];

  return (
    <section
      className="bg-card border-border flex flex-col gap-3 rounded-xl border p-4 shadow-xs"
      onClick={(event) => {
        // A click on empty space (anything that is not a keycap or control)
        // clears the locked key selection.
        if (selectedVk !== null && !(event.target as HTMLElement).closest("button")) {
          onSelectVk(null);
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{t("keyboardView.heatmap.title")}</h2>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label={t("keyboardView.heatmap.title")} className="flex gap-1">
            {LAYOUTS.map((option) => (
              <Button
                key={option}
                type="button"
                size="xs"
                variant={layout === option ? "default" : "outline"}
                aria-pressed={layout === option}
                onClick={() => onLayoutChange(option)}
              >
                {t(`keyboardView.heatmap.layout${option}`)}
              </Button>
            ))}
          </div>
          <div role="group" aria-label={t("keyboardView.heatmap.title")} className="flex gap-1">
            {PALETTES.map((option) => (
              <Button
                key={option}
                type="button"
                size="xs"
                variant={palette === option ? "default" : "outline"}
                aria-pressed={palette === option}
                onClick={() => onPaletteChange(option)}
              >
                {t(`keyboardView.heatmap.palette${option[0].toUpperCase()}${option.slice(1)}`)}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {locks.map((lock) => (
              <LockLamp key={lock.label} label={lock.label} active={lock.active} />
            ))}
          </div>
        </div>
      </div>

      <div className="text-muted-foreground flex items-center justify-end gap-2 text-xs">
        <span>{t("keyboardView.heatmap.less")}</span>
        {[1, 2, 3, 4].map((tier) => (
          <span
            key={tier}
            aria-hidden="true"
            className="size-3 rounded-sm border"
            style={{
              backgroundColor: colors[tier as 1 | 2 | 3 | 4].background,
              borderColor: colors[tier as 1 | 2 | 3 | 4].border,
            }}
          />
        ))}
        <span>{t("keyboardView.heatmap.more")}</span>
      </div>

      <div className="overflow-x-auto pb-1">
        <div className="flex flex-col gap-2" style={{ width: "max-content", minWidth: "100%" }}>
          {clusters.map((cluster, clusterIndex) => (
            <div key={clusterIndex} className="flex flex-col gap-1">
              {cluster.rows.map((row, rowIndex) => (
                <div key={rowIndex} className="flex flex-col gap-1">
                  <div className="flex items-stretch gap-1">
                    {row.caps.map((spec, capIndex) => {
                      const count = countForSpec(spec, keyMap);
                      const tier = heatTier(count, maxCount);
                      const colorSet = tier === 0 ? colors[spec.role] : colors[tier];
                      const canonicalVk = spec.vks[0];
                      const selected = selectedVk !== null && spec.vks.includes(selectedVk);
                      const ariaLabel = t("keyboardView.heatmap.keyAria", {
                        label: spec.fullName,
                        count,
                      });
                      return (
                        <button
                          key={`${clusterIndex}-${rowIndex}-${capIndex}-${spec.fullName}`}
                          type="button"
                          aria-label={ariaLabel}
                          aria-pressed={selected}
                          title={ariaLabel}
                          onClick={() => onSelectVk(selected ? null : canonicalVk)}
                          className={cn(
                            "focus-visible:ring-ring relative flex h-10 shrink-0 flex-col items-center justify-center rounded-md border text-xs font-medium transition-shadow focus-visible:ring-2 focus-visible:outline-none",
                            selected && "ring-primary ring-offset-background ring-2 ring-offset-1"
                          )}
                          style={{
                            width: `calc(${spec.units} * 2.75rem + (${spec.units} - 1) * 0.25rem)`,
                            backgroundColor: colorSet.background,
                            borderColor: colorSet.border,
                            color: colorSet.color,
                          }}
                        >
                          <span className="leading-none">{spec.label}</span>
                          {count > 0 && (
                            <span
                              className="mt-0.5 text-[10px] leading-none tabular-nums"
                              style={{ color: colorSet.subColor }}
                            >
                              {formatCompactCount(count)}
                            </span>
                          )}
                          {spec.homing && (
                            <span
                              aria-hidden="true"
                              className="absolute bottom-1 h-0.5 w-3 rounded-full"
                              style={{ backgroundColor: colorSet.color, opacity: 0.6 }}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {row.gapAfter && <div className="h-1" aria-hidden="true" />}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
