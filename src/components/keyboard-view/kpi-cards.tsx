import type { DailyStats, StatsRange } from "@/commands";

// A0 stub. F2 fills in the four KPI cards.
export type KpiCardsProps = {
  range: StatsRange;
  today: DailyStats;
  period: DailyStats;
  totalKeys: number;
};

export function KpiCards(props: KpiCardsProps): React.ReactElement {
  void props;
  return <div />;
}
