import { useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { FileUp, KeyRound, Lock, Search } from "lucide-react";
import { toast } from "sonner";
import { getConfig, saveConfig, type ConfigView } from "@/commands";
import { useVault } from "@/hooks/use-vault";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useRouter } from "@/lib/router";
import { VAULT_FOCUS_EVENT } from "@/lib/vault-window";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ImportCsvDialog } from "@/components/vault/import-csv-dialog";
import { vaultErrorKey, vaultErrorKeyFromCode } from "@/components/vault/vault-error";
import { VaultAutoLockSelect } from "./vault-auto-lock-select";
import { VaultChangePasswordDialog } from "./vault-change-password-dialog";
import { VaultEntryList } from "./vault-entry-list";
import { VaultLockedView } from "./vault-locked-view";
import { VaultSetupForm } from "./vault-setup-form";

/** How long a focused entry stays highlighted. */
const HIGHLIGHT_MS = 3_000;

/**
 * The vault window: setup before there is a vault, the unlock gate until the
 * password has been entered once in this window, and the credential list for
 * the rest of the window's life.
 *
 * The list is the vault's whole content, so the page owns loading, the search
 * and the entry a module form asked it to point at; a row owns its plaintext.
 */
export function VaultPage() {
  const { t } = useAppTranslation();
  const { search } = useRouter();
  const vault = useVault();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [config, setConfig] = useState<ConfigView | null>(null);
  const [changingPassword, setChangingPassword] = useState(false);
  const [importingCsv, setImportingCsv] = useState(false);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);

  const status = vault.status;
  const session = Boolean(status?.session);

  // A module form that opened this window carries the entry in the URL; one
  // that was already open sends the focus event instead.
  useEffect(() => {
    const focus = new URLSearchParams(search).get("focus");
    if (focus) setFocusId(focus);
  }, [search]);

  useEffect(() => {
    let alive = true;
    const subscription = listen<string>(VAULT_FOCUS_EVENT, (event) => {
      if (!alive || !event.payload) return;
      setQuery("");
      setFocusId(event.payload);
    });
    return () => {
      alive = false;
      subscription.then((stop) => stop());
    };
  }, []);

  // The focus waits for the session and the list: a locked window stores it
  // until the password has been entered, and a still-loading list until its
  // entries arrive.
  useEffect(() => {
    if (!focusId || !session) return;
    if (!vault.entries.some((entry) => entry.id === focusId)) return;
    setQuery("");
    setHighlightId(focusId);
    setFocusId(null);
  }, [focusId, session, vault.entries]);

  useEffect(() => {
    if (!highlightId) return;
    const node = Array.from(document.querySelectorAll<HTMLElement>("[data-vault-entry]")).find(
      (element) => element.dataset.vaultEntry === highlightId
    );
    node?.scrollIntoView({ block: "center", behavior: "smooth" });
    const timer = window.setTimeout(() => setHighlightId(null), HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [highlightId]);

  // The idle timeout is a config value, not vault state; it is read once the
  // vault opens and written back through the ordinary config command.
  useEffect(() => {
    if (!session) return;
    let alive = true;
    void getConfig()
      .then((view) => {
        if (alive) setConfig(view);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [session]);

  // A lock, whether manual or idle, also ends any password change or import in
  // progress.
  useEffect(() => {
    if (!session) {
      setChangingPassword(false);
      setImportingCsv(false);
    }
  }, [session]);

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
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h1 className="sr-only">{t("vault.title")}</h1>
          <p className="text-muted-foreground text-sm">{t("vault.subtitle")}</p>
        </div>
        {session && (
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setImportingCsv(true)}
            >
              <FileUp />
              {t("browser.credentials.import")}
            </Button>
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
        <div className="flex min-h-0 flex-1 flex-col items-start gap-3 overflow-y-auto pr-1">
          <p className="text-destructive text-sm">{t(vaultErrorKeyFromCode(vault.error))}</p>
          <Button variant="outline" size="sm" onClick={() => void vault.refresh()}>
            {t("vault.error.retry")}
          </Button>
        </div>
      ) : !status?.initialized ? (
        <div className="flex min-h-0 flex-1 overflow-y-auto">
          <VaultSetupForm onCreated={() => void vault.refresh()} />
        </div>
      ) : !session ? (
        <div className="flex min-h-0 flex-1 overflow-y-auto">
          <VaultLockedView onUnlocked={() => void vault.refresh()} />
        </div>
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
            {vault.loading && vault.entries.length === 0 ? (
              <Skeleton className="h-24 w-full max-w-md rounded-lg" />
            ) : vault.entries.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t("vault.list.empty")}</p>
            ) : matches.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t("vault.list.noMatch")}</p>
            ) : (
              <VaultEntryList
                entries={matches}
                highlightId={highlightId}
                onReveal={vault.reveal}
                onSave={vault.setEntry}
                onRemove={vault.removeEntry}
              />
            )}
          </div>
        </div>
      )}

      {status?.initialized && session && (
        <VaultChangePasswordDialog
          open={changingPassword}
          remembered={status.remembered}
          onClose={() => setChangingPassword(false)}
          onChanged={() => void vault.refresh()}
        />
      )}

      {status?.initialized && session && (
        <ImportCsvDialog
          open={importingCsv}
          onOpenChange={setImportingCsv}
          onImported={() => void vault.refresh()}
        />
      )}
    </div>
  );
}
