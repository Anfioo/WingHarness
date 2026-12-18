import { ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useVaultStatus } from "@/hooks/use-vault-status";
import { openVaultWindow } from "@/lib/vault-window";
import { cn } from "@/lib/utils";

type VaultEntryBadgeProps = {
  /** The entry to highlight when the badge opens the vault window. */
  entryId?: string;
  /** Render a button instead of a plain badge. Not used inside row buttons. */
  interactive?: boolean;
  className?: string;
};

/**
 * Marks a secret field whose value lives in the credential vault.
 *
 * The interactive form (used on forms) also reports whether the vault window's
 * viewing session is open; the plain form is used where nesting a button would
 * be wrong, such as inside a list row's own button.
 */
export function VaultEntryBadge({ entryId, interactive = false, className }: VaultEntryBadgeProps) {
  const { t } = useAppTranslation();

  if (!interactive) {
    return (
      <Badge variant="outline" className={cn("gap-1 text-[11px] font-normal", className)}>
        <ShieldCheck className="size-3" />
        {t("vault.badge.inVault")}
      </Badge>
    );
  }

  return <VaultEntryLink entryId={entryId} className={className} />;
}

function VaultEntryLink({ entryId, className }: { entryId?: string; className?: string }) {
  const { t } = useAppTranslation();
  const status = useVaultStatus();

  return (
    <button
      type="button"
      className="focus-visible:outline-foreground rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid"
      title={t("vault.badge.openHint")}
      aria-label={t("vault.badge.openHint")}
      onClick={() => void openVaultWindow(entryId)}
    >
      <Badge
        variant="outline"
        className={cn("cursor-pointer gap-1 text-[11px] font-normal", className)}
      >
        <ShieldCheck className="size-3" />
        {t("vault.badge.inVault")}
        {status && (
          <span
            className={cn(
              "text-muted-foreground",
              status.session && "text-emerald-600 dark:text-emerald-400"
            )}
          >
            · {t(status.session ? "vault.badge.unlocked" : "vault.badge.locked")}
          </span>
        )}
      </Badge>
    </button>
  );
}
