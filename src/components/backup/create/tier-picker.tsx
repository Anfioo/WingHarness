import type { BackupTier } from "@/commands";
import { cn } from "@/lib/utils";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Label } from "@/components/ui/label";

const TIERS: BackupTier[] = ["light", "standard", "full"];

type TierPickerProps = {
  value: BackupTier;
  onChange: (tier: BackupTier) => void;
  disabled?: boolean;
};

/** The three level presets, each with the one-line promise it makes. */
export function TierPicker({ value, onChange, disabled = false }: TierPickerProps) {
  const { t } = useAppTranslation();

  return (
    <div className="space-y-2">
      <Label>{t("backup.tier.label")}</Label>
      <div className="grid gap-2 sm:grid-cols-3">
        {TIERS.map((tier) => (
          <button
            key={tier}
            type="button"
            disabled={disabled}
            aria-pressed={value === tier}
            onClick={() => onChange(tier)}
            className={cn(
              "rounded-lg border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50",
              value === tier ? "border-primary bg-primary/5" : "border-border hover:bg-accent/50"
            )}
          >
            <div className="text-sm font-medium">{t(`backup.tier.${tier}`)}</div>
            <p className="text-muted-foreground mt-1 text-xs">{t(`backup.tier.${tier}Hint`)}</p>
          </button>
        ))}
      </div>
    </div>
  );
}
