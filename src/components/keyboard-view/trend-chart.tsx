import type { StatsRange, TrendPoint } from "@/commands";

// A0 stub. F2 fills in the calendar-filled trend chart.
export type TrendChartProps = { range: StatsRange; trend: TrendPoint[] };

export function TrendChart(props: TrendChartProps): React.ReactElement {
  void props;
  return <div />;
}
