import { useAppTranslation } from "@/hooks/use-app-translation";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/** The idle timeouts the page offers; `0` means the vault never locks itself. */
const MINUTES = [1, 5, 10, 15, 30, 60, 0];

type VaultAutoLockSelectProps = {
  value: number | null;
  disabled?: boolean;
  onChange: (minutes: number) => void;
};

/** The idle timeout selector in the page header. */
export function VaultAutoLockSelect({ value, disabled, onChange }: VaultAutoLockSelectProps) {
  const { t } = useAppTranslation();

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Label htmlFor="vault-auto-lock" className="text-muted-foreground text-xs font-normal">
        {t("vault.autoLock.label")}
      </Label>
      <Select
        value={value === null ? undefined : String(value)}
        onValueChange={(next) => onChange(Number(next))}
        disabled={disabled || value === null}
      >
        <SelectTrigger id="vault-auto-lock" size="sm" className="w-32 max-w-full">
          <SelectValue placeholder={t("vault.autoLock.label")} />
        </SelectTrigger>
        <SelectContent>
          {MINUTES.map((minutes) => (
            <SelectItem key={minutes} value={String(minutes)}>
              {minutes === 0
                ? t("vault.autoLock.never")
                : t("vault.autoLock.minutes", { count: minutes })}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
