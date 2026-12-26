import { X } from "lucide-react";
import { canonicalEntryForVk } from "@/components/keyboard-view/keycap-specs";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { formatThousands } from "@/lib/keyboard-view/format";

export type KeyDetailBarProps = {
  keyMap: Record<string, number>;
  selectedVk: number | null;
  periodTotalKeys: number;
  onClearSelection: () => void;
};

export function KeyDetailBar({
  keyMap,
  selectedVk,
  periodTotalKeys,
  onClearSelection,
}: KeyDetailBarProps): React.ReactElement {
  const { t, language } = useAppTranslation();

  if (selectedVk === null) {
    return (
      <div className="bg-muted/40 border-border text-muted-foreground rounded-lg border px-3 py-2 text-sm">
        {t("keyboardView.keyDetail.selectHint")}
      </div>
    );
  }

  const entry = canonicalEntryForVk(selectedVk);
  let count = 0;
  for (const [rawVk, rawCount] of Object.entries(keyMap)) {
    const vk = Number(rawVk);
    if (canonicalEntryForVk(vk).canonicalVk === entry.canonicalVk) {
      count += rawCount;
    }
  }
  const share = periodTotalKeys > 0 ? (count / periodTotalKeys) * 100 : 0;
  const shareText = new Intl.NumberFormat(language, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(share);

  return (
    <section className="bg-card border-border flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border px-4 py-3 shadow-xs">
      <div className="flex min-w-0 flex-col">
        <span className="text-muted-foreground text-xs">{t("keyboardView.keyDetail.title")}</span>
        <span className="truncate text-base font-semibold" title={entry.fullName}>
          {entry.label}
        </span>
      </div>
      <div className="flex flex-col">
        <span className="text-muted-foreground text-xs">{t("keyboardView.keyDetail.hits")}</span>
        <span className="text-base font-semibold tabular-nums">{formatThousands(count)}</span>
      </div>
      <div className="flex min-w-[8rem] flex-1 flex-col gap-1">
        <span className="text-muted-foreground text-xs">{t("keyboardView.keyDetail.share")}</span>
        <div className="flex items-center gap-2">
          <span className="bg-muted h-1.5 flex-1 overflow-hidden rounded-full">
            <span
              className="bg-primary block h-full rounded-full"
              style={{ width: `${Math.min(share, 100)}%` }}
            />
          </span>
          <span className="text-sm font-medium tabular-nums">{shareText}%</span>
        </div>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        aria-label={t("keyboardView.keyDetail.clearSelection")}
        title={t("keyboardView.keyDetail.clearSelection")}
        onClick={onClearSelection}
      >
        <X />
        <span className="hidden sm:inline">{t("keyboardView.keyDetail.clearSelection")}</span>
      </Button>
    </section>
  );
}
