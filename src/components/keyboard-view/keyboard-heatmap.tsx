import type { HeatmapPalette, KeyboardLayout, KeyboardLockStates } from "@/commands";

// A0 stub. F1 fills in the 104/87/60 keycap heatmap and lock indicators.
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

export function KeyboardHeatmap(props: KeyboardHeatmapProps): React.ReactElement {
  void props;
  return <div />;
}
