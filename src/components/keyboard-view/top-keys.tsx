// A0 stub. F1 fills in the Top 10 ranking with single-key selection.
export type TopKeysProps = {
  keyMap: Record<string, number>;
  selectedVk: number | null;
  onSelectVk: (vk: number | null) => void;
};

export function TopKeys(props: TopKeysProps): React.ReactElement {
  void props;
  return <div />;
}
