// A0 stub. F1 fills in the selected key's count and share.
export type KeyDetailBarProps = {
  keyMap: Record<string, number>;
  selectedVk: number | null;
  periodTotalKeys: number;
  onClearSelection: () => void;
};

export function KeyDetailBar(props: KeyDetailBarProps): React.ReactElement {
  void props;
  return <div />;
}
