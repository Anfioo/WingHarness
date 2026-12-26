import type { CollectionStatus, StatsSettings } from "@/commands";

// A0 stub. F2 fills in the collection switches and status banners.
export type PolicyBarProps = {
  settings: StatsSettings;
  collection: CollectionStatus;
  busy: boolean;
  onUpdate: (patch: Partial<StatsSettings>) => Promise<void> | void;
};

export function PolicyBar(props: PolicyBarProps): React.ReactElement {
  void props;
  return <div />;
}
