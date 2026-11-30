import { useMemo, useState } from "react";
import { Lock, Search } from "lucide-react";
import { toast } from "sonner";
import { useVault } from "@/hooks/use-vault";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { vaultErrorKey, vaultErrorKeyFromCode } from "@/components/vault/vault-error";
import { VaultEntryList } from "./vault-entry-list";
import { VaultLockedView } from "./vault-locked-view";
import { VaultSetupForm } from "./vault-setup-form";

/**
 * The vault page: setup before there is a vault, the lock while it is locked,
 * and the credential list once it is open.
 *
 * The list is the vault's whole content, so the page owns loading and the
 * search; a row owns its plaintext and the password prompt in front of it.
 */
export function VaultPage() {
  const { t } = useAppTranslation();
  const vault = useVault();
  const [query, setQuery] = useState("");
  const [locking, setLocking] = useState(false);

  const status = vault.status;

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return vault.entries;
    return vault.entries.filter((entry) =>
      [entry.label, entry.ownerId, entry.field, entry.username ?? "", entry.kind, entry.module]
        .join(" ")
        .toLowerCase()
        .includes(needle)
    );
  }, [query, vault.entries]);

  const lock = async () => {
    setLocking(true);
    try {
      await vault.lock(false);
    } catch (failure) {
      toast.error(t(vaultErrorKey(failure)));
    } finally {
      setLocking(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold">{t("vault.title")}</h1>
          <p className="text-muted-foreground text-sm">{t("vault.subtitle")}</p>
        </div>
        {status?.unlocked && (
          <Button variant="outline" size="sm" disabled={locking} onClick={() => void lock()}>
            <Lock />
            {t("vault.action.lock")}
          </Button>
        )}
      </header>

      {vault.loading && !status ? (
        <Skeleton className="h-24 w-full max-w-md rounded-lg" />
      ) : vault.error ? (
        <p className="text-destructive text-sm">{t(vaultErrorKeyFromCode(vault.error))}</p>
      ) : !status?.initialized ? (
        <VaultSetupForm onCreated={() => void vault.refresh()} />
      ) : !status.unlocked ? (
        <VaultLockedView onUnlocked={() => void vault.refresh()} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-4">
          <div className="relative max-w-sm">
            <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
            <Input
              className="pl-8"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("vault.list.search")}
              aria-label={t("vault.list.search")}
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            {vault.entries.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t("vault.list.empty")}</p>
            ) : matches.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t("vault.list.noMatch")}</p>
            ) : (
              <VaultEntryList
                entries={matches}
                onReveal={vault.reveal}
                onSave={vault.setEntry}
                onRemove={vault.removeEntry}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
