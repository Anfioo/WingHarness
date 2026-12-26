import { buildTopKeyRanking } from "@/components/keyboard-view/keycap-specs";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { formatThousands } from "@/lib/keyboard-view/format";
import { cn } from "@/lib/utils";

export type TopKeysProps = {
  keyMap: Record<string, number>;
  selectedVk: number | null;
  onSelectVk: (vk: number | null) => void;
};

export function TopKeys({ keyMap, selectedVk, onSelectVk }: TopKeysProps): React.ReactElement {
  const { t } = useAppTranslation();
  const ranking = buildTopKeyRanking(keyMap, 10);
  const maxCount = ranking[0]?.count ?? 0;

  return (
    <section className="bg-card border-border flex flex-col gap-3 rounded-xl border p-4 shadow-xs">
      <h2 className="text-base font-semibold">{t("keyboardView.topKeys.title")}</h2>
      {ranking.length === 0 ? (
        <div className="text-muted-foreground py-8 text-center text-sm">
          {t("keyboardView.topKeys.empty")}
        </div>
      ) : (
        <ol className="flex flex-col gap-1">
          {ranking.map((row, index) => {
            const selected = selectedVk === row.vk;
            return (
              <li key={row.vk}>
                <button
                  type="button"
                  aria-pressed={selected}
                  title={row.fullName}
                  onClick={() => onSelectVk(selected ? null : row.vk)}
                  className={cn(
                    "focus-visible:ring-ring flex w-full items-center gap-3 rounded-md border px-2.5 py-1.5 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:outline-none",
                    selected
                      ? "border-primary/60 bg-primary/10"
                      : "hover:bg-accent/60 border-transparent"
                  )}
                >
                  <span className="text-muted-foreground w-5 shrink-0 text-right text-xs tabular-nums">
                    {index + 1}
                  </span>
                  <span className="w-12 shrink-0 truncate font-medium">{row.label}</span>
                  <span className="bg-muted h-1.5 flex-1 overflow-hidden rounded-full">
                    <span
                      className={cn(
                        "block h-full rounded-full",
                        selected ? "bg-primary" : "bg-primary/70"
                      )}
                      style={{ width: `${(row.count / maxCount) * 100}%` }}
                    />
                  </span>
                  <span className="w-20 shrink-0 text-right text-xs tabular-nums">
                    {formatThousands(row.count)} {t("keyboardView.topKeys.hits")}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
