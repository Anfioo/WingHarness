import { useEffect, useMemo, useState } from "react";
import { KeyRound, Lock, Search } from "lucide-react";
import { toast } from "sonner";
import { getConfig, saveConfig, type ConfigView } from "@/commands";
import { useVault } from "@/hooks/use-vault";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { vaultErrorKey, vaultErrorKeyFromCode } from "@/components/vault/vault-error";
import { VaultAutoLockSelect } from "./vault-auto-lock-select";
import { VaultChangePasswordDialog } from "./vault-change-password-dialog";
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
  const [busy, setBusy] = useState(false);
  const [config, setConfig] = useState<ConfigView | null>(null);
  const [changingPassword, setChangingPassword] = useState(false);

  const status = vault.status;
  const unlocked = Boolean(status?.unlocked);

  // The idle timeout is a config value, not vault state; it is read once the
  // vault opens and written back through the ordinary config command.
  useEffect(() => {
    if (!unlocked) return;
    let alive = true;
    void getConfig()
      .then((view) => {
        if (alive) setConfig(view);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [unlocked]);

  // A lock, whether manual or idle, also ends any password change in progress.
  useEffect(() => {
    if (!unlocked) setChangingPassword(false);
  }, [unlocked]);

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

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      toast.error(t(vaultErrorKey(failure)));
    } finally {
      setBusy(false);
    }
  };

  const changeAutoLock = async (minutes: number) => {
    if (!config) return;
    try {
      const saved = await saveConfig({
        ...config.config,
        vault: { ...config.config.vault, autoLockMinutes: minutes },
      });
      setConfig(saved);
      vault.touch();
      await vault.refresh();
    } catch {
      toast.error(t("config.saveFailed"));
    }
  };

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold">{t("vault.title")}</h1>
          <p className="text-muted-foreground text-sm">{t("vault.subtitle")}</p>
        </div>
        {unlocked && (
          <div className="flex flex-wrap items-center gap-2">
            <VaultAutoLockSelect
              value={config ? config.config.vault.autoLockMinutes : null}
              disabled={busy}
              onChange={(minutes) => void changeAutoLock(minutes)}
            />
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setChangingPassword(true)}
            >
              <KeyRound />
              {t("vault.changePassword.title")}
            </Button>
            {status?.remembered && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void run(() => vault.lock(true))}
              >
                {t("vault.action.forgetDevice")}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void run(() => vault.lock(false))}
            >
              <Lock />
              {t("vault.action.lock")}
            </Button>
          </div>
        )}
      </header>

      {vault.loading && !status ? (
        <Skeleton className="h-24 w-full max-w-md rounded-lg" />
      ) : vault.error ? (
        <p className="text-destructive text-sm">{t(vaultErrorKeyFromCode(vault.error))}</p>
      ) : !status?.initialized ? (
        <VaultSetupForm onCreated={() => void vault.refresh()} />
      ) : !status.unlocked ? (
        <VaultLockedView remembered={status.remembered} onUnlocked={() => void vault.refresh()} />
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

      {status?.initialized && (
        <VaultChangePasswordDialog
          open={changingPassword}
          remembered={status.remembered}
          onClose={() => setChangingPassword(false)}
          onChanged={() => void vault.refresh()}
        />
      )}
    </div>
  );
}
