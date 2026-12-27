import { useEffect, useMemo, useRef, useState } from "react";
import type { HeatmapPalette, KeyboardLayout, KeyboardLockStates } from "@/commands";
import {
  ALL_KEYCAP_SPECS,
  keycapClusters,
  type KeyCapSpec,
  type KeyRole,
  type MainCluster,
  type NavCluster,
  type NumpadCluster,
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
  pressedVks: number[];
  selectedVk: number | null;
  onSelectVk: (vk: number | null) => void;
  onLayoutChange: (layout: KeyboardLayout) => void;
  onPaletteChange: (palette: HeatmapPalette) => void;
};

const LAYOUTS: KeyboardLayout[] = ["104", "87", "60"];
const PALETTES: HeatmapPalette[] = ["theme", "nebula", "thermal"];
const PALETTE_DOTS: Record<HeatmapPalette, string> = {
  theme: "var(--primary)",
  nebula: "#9333ea",
  thermal: "#d97706",
};

type CapVariant = KeyRole | 1 | 2 | 3 | 4;

type CapColors = {
  faceTop: string;
  faceBottom: string;
  skirt: string;
  border: string;
  fg: string;
  subFg: string;
  glow?: string;
};

function skirtOf(faceBottom: string): string {
  return `color-mix(in oklch, ${faceBottom} 78%, black 22%)`;
}

// Base alpha and modifier keycaps follow the app's shadcn theme tokens in both
// themes, so a preset or light/dark switch repaints them without a code table.
function baseKeyColors(): Record<KeyRole, CapColors> {
  const alphaBottom = "color-mix(in oklch, var(--card) 84%, var(--foreground) 16%)";
  const modifierBottom = "color-mix(in oklch, var(--muted) 78%, var(--foreground) 22%)";
  return {
    alpha: {
      faceTop: "color-mix(in oklch, var(--card) 94%, var(--foreground) 6%)",
      faceBottom: alphaBottom,
      skirt: skirtOf(alphaBottom),
      border: "var(--border)",
      fg: "var(--foreground)",
      subFg: "var(--muted-foreground)",
    },
    modifier: {
      faceTop: "color-mix(in oklch, var(--muted) 88%, var(--foreground) 12%)",
      faceBottom: modifierBottom,
      skirt: skirtOf(modifierBottom),
      border: "var(--border)",
      fg: "color-mix(in oklch, var(--foreground) 88%, var(--muted-foreground))",
      subFg: "var(--muted-foreground)",
    },
  };
}

// The `theme` ramp is derived live from `--primary` / `--card` / `--border`, so
// switching the shadcn preset or mode updates every tier through CSS variables.
function themePalette(): Record<CapVariant, CapColors> {
  const top = (pct: number) => `color-mix(in oklch, var(--primary) ${pct}%, var(--card))`;
  const border = (pct: number) => `color-mix(in oklch, var(--primary) ${pct}%, var(--border))`;
  const subOnTint = "color-mix(in oklch, var(--foreground) 68%, var(--muted-foreground))";
  const subOnStrong = "color-mix(in oklch, var(--primary-foreground) 80%, var(--primary))";
  return {
    ...baseKeyColors(),
    1: {
      faceTop: top(12),
      faceBottom: top(20),
      skirt: skirtOf(top(28)),
      border: border(35),
      fg: "var(--foreground)",
      subFg: subOnTint,
    },
    2: {
      faceTop: top(30),
      faceBottom: top(40),
      skirt: skirtOf(top(52)),
      border: border(55),
      fg: "var(--foreground)",
      subFg: subOnTint,
    },
    3: {
      faceTop: top(60),
      faceBottom: top(72),
      skirt: skirtOf(top(80)),
      border: border(75),
      fg: "var(--primary-foreground)",
      subFg: subOnStrong,
    },
    4: {
      faceTop: top(84),
      faceBottom: top(94),
      skirt: skirtOf(top(96)),
      border: border(95),
      fg: "var(--primary-foreground)",
      subFg: subOnStrong,
      glow: "color-mix(in oklch, var(--primary) 30%, transparent)",
    },
  };
}

const THEME_COLORS = themePalette();
const BASE_KEY_COLORS = baseKeyColors();

const NEBULA_LIGHT: Record<1 | 2 | 3 | 4, CapColors> = {
  1: {
    faceTop: "#f0e6ff",
    faceBottom: "#e3d0ff",
    skirt: "#c9a8f5",
    border: "#b794f4",
    fg: "#4c1d95",
    subFg: "#7e22ce",
  },
  2: {
    faceTop: "#d8b4fe",
    faceBottom: "#c084fc",
    skirt: "#9d5ce8",
    border: "#9333ea",
    fg: "#3b0764",
    subFg: "#581c87",
  },
  3: {
    faceTop: "#a855f7",
    faceBottom: "#9333ea",
    skirt: "#6b21a8",
    border: "#7e22ce",
    fg: "#ffffff",
    subFg: "#f3e8ff",
  },
  4: {
    faceTop: "#db2777",
    faceBottom: "#be185d",
    skirt: "#9d174d",
    border: "#9d174d",
    fg: "#ffffff",
    subFg: "#fce7f3",
    glow: "rgba(190, 24, 93, 0.35)",
  },
};

const NEBULA_DARK: Record<1 | 2 | 3 | 4, CapColors> = {
  1: {
    faceTop: "#3b2d63",
    faceBottom: "#32255a",
    skirt: "#241b45",
    border: "#5b479c",
    fg: "#f3e8ff",
    subFg: "#c4b5fd",
  },
  2: {
    faceTop: "#6d28d9",
    faceBottom: "#5b21b6",
    skirt: "#4c1d95",
    border: "#a855f7",
    fg: "#faf5ff",
    subFg: "#e9d5ff",
  },
  3: {
    faceTop: "#c026d3",
    faceBottom: "#a21caf",
    skirt: "#86198f",
    border: "#e879f9",
    fg: "#fdf4ff",
    subFg: "#fae8ff",
    glow: "rgba(232, 121, 249, 0.35)",
  },
  4: {
    faceTop: "#f43f5e",
    faceBottom: "#e11d48",
    skirt: "#be123c",
    border: "#fb7185",
    fg: "#fff1f2",
    subFg: "#ffe4e6",
    glow: "rgba(251, 113, 133, 0.35)",
  },
};

const THERMAL_LIGHT: Record<1 | 2 | 3 | 4, CapColors> = {
  1: {
    faceTop: "#d1fae5",
    faceBottom: "#a7f3d0",
    skirt: "#6ee7b7",
    border: "#34d399",
    fg: "#064e3b",
    subFg: "#047857",
  },
  2: {
    faceTop: "#fef3c7",
    faceBottom: "#fde68a",
    skirt: "#fbbf24",
    border: "#f59e0b",
    fg: "#78350f",
    subFg: "#b45309",
  },
  3: {
    faceTop: "#fb923c",
    faceBottom: "#f97316",
    skirt: "#ea580c",
    border: "#c2410c",
    fg: "#ffffff",
    subFg: "#ffedd5",
  },
  4: {
    faceTop: "#ef4444",
    faceBottom: "#dc2626",
    skirt: "#b91c1c",
    border: "#991b1b",
    fg: "#ffffff",
    subFg: "#fee2e2",
    glow: "rgba(185, 28, 28, 0.35)",
  },
};

const THERMAL_DARK: Record<1 | 2 | 3 | 4, CapColors> = {
  1: {
    faceTop: "#0e7490",
    faceBottom: "#155e75",
    skirt: "#164e63",
    border: "#22d3ee",
    fg: "#ecfeff",
    subFg: "#a5f3fc",
  },
  2: {
    faceTop: "#15803d",
    faceBottom: "#166534",
    skirt: "#14532d",
    border: "#4ade80",
    fg: "#f0fdf4",
    subFg: "#bbf7d0",
  },
  3: {
    faceTop: "#d97706",
    faceBottom: "#b45309",
    skirt: "#92400e",
    border: "#fbbf24",
    fg: "#fffbeb",
    subFg: "#fef3c7",
    glow: "rgba(251, 191, 36, 0.35)",
  },
  4: {
    faceTop: "#dc2626",
    faceBottom: "#b91c1c",
    skirt: "#991b1b",
    border: "#f87171",
    fg: "#fef2f2",
    subFg: "#fee2e2",
    glow: "rgba(248, 113, 113, 0.35)",
  },
};

function paletteColors(palette: HeatmapPalette, dark: boolean): Record<CapVariant, CapColors> {
  if (palette === "theme") return THEME_COLORS;
  if (palette === "nebula") {
    return { ...BASE_KEY_COLORS, ...(dark ? NEBULA_DARK : NEBULA_LIGHT) };
  }
  return { ...BASE_KEY_COLORS, ...(dark ? THERMAL_DARK : THERMAL_LIGHT) };
}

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

type KeyboardGeometry = {
  unitPx: number;
  gapPx: number;
  keyH: number;
  fRowH: number;
  clusterGap: number;
  sectionGap: number;
  bezelPad: number;
  platePad: number;
  fGapEsc: number;
  fGapMid: number;
  fGapRight: number;
  mainWidth: number;
};

// Solves the keycap unit size from the measured container width so the 104 /
// 87 / 60 chassis always fills the card and the F-row matches the 15u main width.
function computeKeyboardGeometry(availableWidth: number, layout: KeyboardLayout): KeyboardGeometry {
  const bezelPad = 5;
  const platePad = availableWidth >= 760 ? 10 : 7;
  const gapPx = availableWidth >= 820 ? 3.5 : 2.8;
  const clusterGap = layout === "60" ? 0 : availableWidth >= 860 ? 13 : 9;
  const sectionGap = layout === "60" ? 0 : availableWidth >= 860 ? 9 : 7;

  const [totalUnits, totalGaps, clusterGapCount, maxUnit, capWidth] =
    layout === "87"
      ? [18, 16, 1, 42, 860]
      : layout === "60"
        ? [15, 14, 0, 46, 740]
        : [22, 19, 2, 40, 980];

  const targetWidth = Math.min(Math.max(availableWidth - 6, 520), capWidth);
  const chrome = 2 * (bezelPad + platePad) + clusterGapCount * clusterGap + totalGaps * gapPx;
  const unitPx = Math.min(Math.max((targetWidth - chrome) / totalUnits, 22), maxUnit);
  const keyH = Math.min(Math.max(unitPx * 1.12, 30), 44);
  const fRowH = Math.min(Math.max(keyH * 0.84, 25), 36);

  const mainWidth = 15 * unitPx + 14 * gapPx;
  const fKeysAndInnerGaps = 13 * unitPx + 9 * gapPx;
  const remaining = Math.max(mainWidth - fKeysAndInnerGaps, 0);
  const fGapEsc = remaining * 0.5;
  const fGapMid = remaining * 0.25;
  const fGapRight = remaining - fGapEsc - fGapMid;

  return {
    unitPx,
    gapPx,
    keyH,
    fRowH,
    clusterGap,
    sectionGap,
    bezelPad,
    platePad,
    fGapEsc,
    fGapMid,
    fGapRight,
    mainWidth,
  };
}

function unitWidth(units: number, geo: KeyboardGeometry): number {
  return units * geo.unitPx + (units - 1) * geo.gapPx;
}

function useIsDarkMode(): boolean {
  const [dark, setDark] = useState(() =>
    typeof document === "undefined" ? false : document.documentElement.classList.contains("dark")
  );

  useEffect(() => {
    const root = document.documentElement;
    const update = () => setDark(root.classList.contains("dark"));
    update();
    const observer = new MutationObserver(update);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  return dark;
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

function LockLed({ label, active }: { label: string; active: boolean }) {
  return (
    <span className="flex flex-col items-center justify-center gap-[2.5px]">
      <span
        aria-hidden="true"
        className="h-[3px] w-[10px] rounded-full"
        style={{
          backgroundColor: active
            ? "#10b981"
            : "color-mix(in oklch, var(--muted-foreground) 35%, var(--muted))",
          boxShadow: active ? "0 0 5px 0.5px rgba(16, 185, 129, 0.5)" : undefined,
        }}
      />
      <span
        className={cn(
          "text-[9px] leading-none font-bold uppercase",
          active ? "text-foreground" : "text-muted-foreground"
        )}
      >
        {label}
      </span>
    </span>
  );
}

export function KeyboardHeatmap({
  keyMap,
  layout,
  palette,
  lockStates,
  pressedVks,
  selectedVk,
  onSelectVk,
  onLayoutChange,
  onPaletteChange,
}: KeyboardHeatmapProps): React.ReactElement {
  const { t } = useAppTranslation();
  const dark = useIsDarkMode();
  const colors = useMemo(() => paletteColors(palette, dark), [palette, dark]);
  const pressedSet = useMemo(() => new Set(pressedVks), [pressedVks]);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageWidth, setStageWidth] = useState(0);

  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const measure = () => {
      const next = Math.round(node.getBoundingClientRect().width);
      setStageWidth((current) => (current === next ? current : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const fallbackWidth = layout === "60" ? 740 : layout === "87" ? 860 : 980;
  const geo = computeKeyboardGeometry(stageWidth > 0 ? stageWidth : fallbackWidth, layout);
  const clusters = keycapClusters(layout);

  const maxCount = Math.max(0, ...ALL_KEYCAP_SPECS.map((spec) => countForSpec(spec, keyMap)));
  let peakSpec: KeyCapSpec | null = null;
  let peakCount = 0;
  for (const spec of ALL_KEYCAP_SPECS) {
    const count = countForSpec(spec, keyMap);
    if (count > peakCount) {
      peakCount = count;
      peakSpec = spec;
    }
  }

  const locks = [
    { key: "caps", label: t("keyboardView.heatmap.lockCaps"), active: lockStates.capsLock },
    { key: "num", label: t("keyboardView.heatmap.lockNum"), active: lockStates.numLock },
    { key: "scroll", label: t("keyboardView.heatmap.lockScroll"), active: lockStates.scrollLock },
  ];

  const isLockedKey = (spec: KeyCapSpec): boolean =>
    (spec.fullName === "Caps Lock" && lockStates.capsLock) ||
    (spec.fullName === "Num Lock" && lockStates.numLock) ||
    (spec.fullName === "Scroll Lock" && lockStates.scrollLock);

  const showInlineCounts = geo.keyH >= 34 && geo.unitPx >= 28;

  const renderCap = (spec: KeyCapSpec, height: number, isFunctionRow: boolean) => {
    const count = countForSpec(spec, keyMap);
    const tier = heatTier(count, maxCount);
    const colorSet = tier === 0 ? colors[spec.role] : colors[tier];
    const canonicalVk = spec.vks[0];
    const selected = selectedVk !== null && spec.vks.includes(selectedVk);
    const pressed = spec.vks.some((vk) => pressedSet.has(vk));
    const isPeak = peakSpec === spec && count > 0;
    const lampOn = isLockedKey(spec);
    const capWidth = unitWidth(spec.units, geo);
    const ariaLabel = t("keyboardView.heatmap.keyAria", { label: spec.fullName, count });
    const showInlineCount = showInlineCounts && !isFunctionRow && count > 0 && capWidth >= 26;

    const labelLength = spec.label.length;
    let labelPx: number;
    if (labelLength <= 1) {
      labelPx = isFunctionRow ? 11 : geo.unitPx >= 34 ? 12.5 : 11.2;
    } else if (labelLength === 2) {
      labelPx = geo.unitPx >= 34 ? 11 : 10;
    } else if (spec.units >= 1.5) {
      labelPx = geo.unitPx >= 34 ? 11.2 : 10.2;
    } else {
      labelPx = geo.unitPx >= 34 ? 9.8 : 8.8;
    }

    const borderColor = pressed
      ? "var(--primary)"
      : selected
        ? "var(--primary)"
        : isPeak
          ? "#f59e0b"
          : colorSet.border;

    const faceTop = pressed
      ? "color-mix(in oklch, var(--primary) 62%, var(--card))"
      : colorSet.faceTop;
    const faceBottom = pressed
      ? "color-mix(in oklch, var(--primary) 92%, var(--card))"
      : colorSet.faceBottom;
    const skirt = pressed ? "color-mix(in oklch, var(--primary) 70%, black 30%)" : colorSet.skirt;
    const fg = pressed ? "var(--primary-foreground)" : colorSet.fg;
    const subFg = pressed
      ? "color-mix(in oklch, var(--primary-foreground) 80%, var(--primary))"
      : colorSet.subFg;

    const shadows = [
      "0 1.5px 2.5px rgba(0, 0, 0, 0.32)",
      colorSet.glow ? `0 2px 8px ${colorSet.glow}` : "",
      selected ? "0 0 0 2px var(--card), 0 0 0 3.5px var(--primary)" : "",
      pressed
        ? "0 0 0 2px var(--primary), 0 0 14px color-mix(in oklch, var(--primary) 60%, transparent), inset 0 2px 5px rgba(0, 0, 0, 0.35)"
        : "",
    ]
      .filter(Boolean)
      .join(", ");

    return (
      <button
        key={spec.fullName}
        type="button"
        data-keycap="true"
        data-pressed={pressed ? "true" : "false"}
        aria-label={ariaLabel}
        aria-pressed={selected}
        title={ariaLabel}
        onClick={() => onSelectVk(selected ? null : canonicalVk)}
        className={cn(
          "hover:border-primary focus-visible:outline-ring relative flex shrink-0 rounded-[6px] border border-[color:var(--cap-border)] p-0 transition-[transform,box-shadow,border-color,background-color] focus-visible:outline-2 focus-visible:outline-offset-2",
          pressed && "z-10"
        )}
        style={
          {
            "--cap-border": borderColor,
            width: capWidth,
            height,
            backgroundColor: skirt,
            paddingTop: "0.5px",
            paddingRight: "1px",
            paddingBottom: pressed
              ? isFunctionRow
                ? "1px"
                : "2px"
              : isFunctionRow
                ? "2.5px"
                : "3.5px",
            paddingLeft: "1px",
            boxShadow: shadows,
            transform: pressed ? "translateY(2.5px) scale(0.95)" : undefined,
          } as React.CSSProperties
        }
      >
        <span
          className="relative flex h-full w-full flex-col items-center justify-center gap-0.5 overflow-hidden rounded-[4.5px] border-t px-[1.5px] py-[1px]"
          style={{
            backgroundImage: `linear-gradient(180deg, ${faceTop} 0%, ${faceBottom} 100%)`,
            borderTopColor: "rgba(255, 255, 255, 0.24)",
            color: fg,
          }}
        >
          <span
            className={cn(
              "leading-none",
              count > 0 ? "font-bold" : "font-semibold",
              pressed && "translate-y-[1px]"
            )}
            style={{ fontSize: labelPx, color: fg }}
          >
            {spec.label}
          </span>
          {showInlineCount && (
            <span
              className="text-[10px] leading-none font-medium tabular-nums"
              style={{ color: subFg }}
            >
              {formatCompactCount(count)}
            </span>
          )}
        </span>
        {spec.homing && !showInlineCount && (
          <span
            aria-hidden="true"
            className="absolute bottom-[3.5px] left-1/2 h-[1.5px] w-[9px] -translate-x-1/2 rounded-full"
            style={{ backgroundColor: subFg }}
          />
        )}
        {isPeak && (
          <span
            aria-hidden="true"
            className="absolute top-[3px] right-[3px] size-[5px] rounded-full border"
            style={{ backgroundColor: "#fde047", borderColor: "#ea580c" }}
          />
        )}
        {lampOn && (
          <span
            aria-hidden="true"
            className="absolute top-[3px] left-[3px] size-[4.5px] rounded-full"
            style={{ backgroundColor: "#10b981", boxShadow: "0 0 5px rgba(16, 185, 129, 0.8)" }}
          />
        )}
      </button>
    );
  };

  const renderMain = (cluster: MainCluster) => (
    <div
      key="main"
      className="flex shrink-0 flex-col"
      style={{ width: geo.mainWidth, gap: geo.gapPx }}
    >
      {cluster.functionRow && (
        <>
          <div className="flex items-center" style={{ width: geo.mainWidth, height: geo.fRowH }}>
            {renderCap(cluster.functionRow[0], geo.fRowH, true)}
            <div aria-hidden="true" style={{ width: geo.fGapEsc }} />
            <div className="flex" style={{ gap: geo.gapPx }}>
              {cluster.functionRow.slice(1, 5).map((spec) => renderCap(spec, geo.fRowH, true))}
            </div>
            <div aria-hidden="true" style={{ width: geo.fGapMid }} />
            <div className="flex" style={{ gap: geo.gapPx }}>
              {cluster.functionRow.slice(5, 9).map((spec) => renderCap(spec, geo.fRowH, true))}
            </div>
            <div aria-hidden="true" style={{ width: geo.fGapRight }} />
            <div className="flex" style={{ gap: geo.gapPx }}>
              {cluster.functionRow.slice(9, 13).map((spec) => renderCap(spec, geo.fRowH, true))}
            </div>
          </div>
          <div aria-hidden="true" style={{ height: geo.sectionGap }} />
        </>
      )}
      {cluster.rows.map((row, rowIndex) => (
        <div key={rowIndex} className="flex items-center" style={{ gap: geo.gapPx }}>
          {row.map((spec) => renderCap(spec, geo.keyH, false))}
        </div>
      ))}
    </div>
  );

  const blankCell = (key: string, width: number, height: number) => (
    <div key={key} aria-hidden="true" style={{ width, height }} />
  );

  const renderNav = (cluster: NavCluster) => (
    <div key="nav" className="flex shrink-0 flex-col" style={{ gap: geo.gapPx }}>
      <div className="flex" style={{ gap: geo.gapPx }}>
        {cluster.systemRow.map((spec) => renderCap(spec, geo.fRowH, true))}
      </div>
      <div aria-hidden="true" style={{ height: geo.sectionGap }} />
      {cluster.editRows.map((row, rowIndex) => (
        <div key={rowIndex} className="flex" style={{ gap: geo.gapPx }}>
          {row.map((spec) => renderCap(spec, geo.keyH, false))}
        </div>
      ))}
      <div aria-hidden="true" style={{ height: geo.keyH }} />
      <div className="flex" style={{ gap: geo.gapPx }}>
        {cluster.arrowUpRow.map((spec, index) =>
          spec
            ? renderCap(spec, geo.keyH, false)
            : blankCell(`arrow-up-${index}`, unitWidth(1, geo), geo.keyH)
        )}
      </div>
      <div className="flex" style={{ gap: geo.gapPx }}>
        {cluster.arrowBottomRow.map((spec, index) =>
          spec
            ? renderCap(spec, geo.keyH, false)
            : blankCell(`arrow-bottom-${index}`, unitWidth(1, geo), geo.keyH)
        )}
      </div>
    </div>
  );

  const renderNumpad = (cluster: NumpadCluster) => {
    const clusterWidth = unitWidth(4, geo);
    const tallH = geo.keyH * 2 + geo.gapPx;
    return (
      <div
        key="numpad"
        className="flex shrink-0 flex-col"
        style={{ gap: geo.gapPx, width: clusterWidth }}
      >
        <div
          role="group"
          className="border-border bg-background/70 flex items-center justify-around rounded-[5.5px] border px-[10px]"
          style={{ width: clusterWidth, height: geo.fRowH }}
        >
          {locks.map((lock) => (
            <LockLed key={lock.key} label={lock.label} active={lock.active} />
          ))}
        </div>
        <div aria-hidden="true" style={{ height: geo.sectionGap }} />
        <div className="flex" style={{ gap: geo.gapPx }}>
          {cluster.topRow.map((spec) => renderCap(spec, geo.keyH, false))}
        </div>
        <div className="flex items-start" style={{ gap: geo.gapPx }}>
          <div className="flex flex-col" style={{ gap: geo.gapPx }}>
            {cluster.leftRows.map((row, rowIndex) => (
              <div key={rowIndex} className="flex" style={{ gap: geo.gapPx }}>
                {row.map((spec) => renderCap(spec, geo.keyH, false))}
              </div>
            ))}
          </div>
          <div className="flex flex-col" style={{ gap: geo.gapPx }}>
            {cluster.rightKeys.map((spec) => renderCap(spec, tallH, false))}
          </div>
        </div>
      </div>
    );
  };

  const renderCluster = (cluster: ReturnType<typeof keycapClusters>[number]) => {
    if (cluster.kind === "main") return renderMain(cluster);
    if (cluster.kind === "nav") return renderNav(cluster);
    return renderNumpad(cluster);
  };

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
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: PALETTE_DOTS[option] }}
                />
                {t(`keyboardView.heatmap.palette${option[0].toUpperCase()}${option.slice(1)}`)}
              </Button>
            ))}
          </div>
          {layout !== "104" && (
            <div className="flex flex-wrap items-center gap-1.5">
              {locks.map((lock) => (
                <LockLamp key={lock.key} label={lock.label} active={lock.active} />
              ))}
            </div>
          )}
        </div>
      </div>

      <div ref={stageRef} className="w-full overflow-x-auto">
        <div className="flex w-max min-w-full justify-center py-1">
          <div
            className="border-b-[3px]"
            style={{
              padding: geo.bezelPad,
              borderRadius: 14,
              backgroundColor: "color-mix(in oklch, var(--card) 70%, var(--muted) 30%)",
              backgroundImage:
                "linear-gradient(180deg, color-mix(in oklch, var(--card) 72%, var(--muted) 28%) 0%, color-mix(in oklch, var(--muted) 86%, var(--background) 14%) 100%)",
              borderColor: "var(--border)",
              boxShadow: "0 6px 16px -2px rgba(0, 0, 0, 0.28)",
            }}
          >
            <div
              className="flex items-start border"
              style={{
                padding: geo.platePad,
                gap: geo.clusterGap,
                borderRadius: 10,
                backgroundColor: "color-mix(in oklch, var(--muted) 82%, var(--background) 18%)",
                borderColor: "var(--border)",
                boxShadow: "inset 0 2px 6px rgba(0, 0, 0, 0.2)",
              }}
            >
              {clusters.map((cluster) => renderCluster(cluster))}
            </div>
          </div>
        </div>
      </div>

      <div className="text-muted-foreground flex items-center justify-center gap-2 text-xs">
        <span>{t("keyboardView.heatmap.less")}</span>
        <span className="flex items-center gap-1">
          {[1, 2, 3, 4].map((tier) => (
            <span
              key={tier}
              aria-hidden="true"
              className="h-2 w-[18px] rounded-[2.5px] border"
              style={{
                backgroundColor: colors[tier as 1 | 2 | 3 | 4].faceTop,
                borderColor: colors[tier as 1 | 2 | 3 | 4].border,
              }}
            />
          ))}
        </span>
        <span>{t("keyboardView.heatmap.more")}</span>
      </div>
    </section>
  );
}
