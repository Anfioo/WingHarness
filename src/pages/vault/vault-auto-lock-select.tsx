import { Loader2 } from "lucide-react";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Button } from "@/components/ui/button";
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

export type AutoLockState = "loading" | "ready" | "failed";

type VaultAutoLockSelectProps = {
  value: number | null;
  state: AutoLockState;
  error?: string | null;
  disabled?: boolean;
  onRetry: () => void;
  onChange: (minutes: number) => void;
};

/** The idle timeout selector in the page header. */
export function VaultAutoLockSelect({
  value,
  state,
  error = null,
  disabled,
  onRetry,
  onChange,
}: VaultAutoLockSelectProps) {
  const { t } = useAppTranslation();

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Label
        htmlFor={state === "ready" ? "vault-auto-lock" : undefined}
        className="text-muted-foreground text-xs font-normal"
      >
        {t("vault.autoLock.label")}
      </Label>
      {state === "loading" ? (
        <span role="status" className="text-muted-foreground flex h-8 items-center gap-1.5 text-xs">
          <Loader2
            className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
            aria-hidden
          />
          {t("vault.autoLock.loading")}
        </span>
      ) : state === "failed" ? (
        <span className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-foreground">{t("vault.autoLock.unavailable")}</span>
          <Button type="button" variant="outline" size="xs" disabled={disabled} onClick={onRetry}>
            {t("vault.error.retry")}
          </Button>
        </span>
      ) : (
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
      )}
      {error && (
        <span role="alert" className="text-foreground text-xs">
          {error}
        </span>
      )}
    </div>
  );
}
