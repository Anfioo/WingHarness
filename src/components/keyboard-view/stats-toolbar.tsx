import type { StatsRange } from "@/commands";

// A0 stub. F2 fills in the range switcher, refresh and clear controls.
export type StatsToolbarProps = {
  range: StatsRange;
  refreshing: boolean;
  busy: boolean;
  onRangeChange: (range: StatsRange) => void;
  onRefresh: () => void;
  onClearToday: () => void;
  onClearAll: () => void;
};

export function StatsToolbar(props: StatsToolbarProps): React.ReactElement {
  void props;
  return <div />;
}
