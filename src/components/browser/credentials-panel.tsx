import { useState } from "react";
import { AlertCircle, KeyRound, Loader2, Pencil, Plus, ShieldAlert, Trash2 } from "lucide-react";
import type { BrowserCredentialView } from "@/commands";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { PopoverContent } from "@/components/ui/popover";
import { useAppTranslation } from "@/hooks/use-app-translation";

export type CredentialsPanelProps = {
  /** The exact site the list belongs to; filled in by the active tab. */
  origin: string;
  /** The page is served over plain http, so a fill is sent in clear text. */
  insecure: boolean;
  entries: BrowserCredentialView[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  locked: boolean;
  initialized: boolean | null;
  onUnlock: () => void;
  onAdd: () => void;
  onEdit: (entry: BrowserCredentialView) => void;
  onRemove: (entry: BrowserCredentialView) => Promise<void>;
  onFill: (entry: BrowserCredentialView) => Promise<void>;
  onManage: () => void;
};

/** The vault stores milliseconds; the panel shows the reader's local form. */
function formatUpdatedAt(value: number, language: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString(language);
}

/**
 * The saved accounts for the active tab.
 *
 * It renders the popover's content only: the web view owns the open state and
 * the anchor, because the anchor is the toolbar's key button. Nothing here
 * touches a command — save, remove and fill arrive as callbacks, and a failure
 * is toasted by the caller with the mapped copy.
 */
export function CredentialsPanel({
  origin,
  insecure,
  entries,
  loading,
  error,
  onRetry,
  locked,
  initialized,
  onUnlock,
  onAdd,
  onEdit,
  onRemove,
  onFill,
  onManage,
}: CredentialsPanelProps) {
  const { t, language } = useAppTranslation();

  const [pendingDelete, setPendingDelete] = useState<BrowserCredentialView | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [fillingId, setFillingId] = useState<string | null>(null);

  const fill = async (entry: BrowserCredentialView) => {
    if (fillingId !== null) return;
    setFillingId(entry.id);
    try {
      await onFill(entry);
    } catch {
      // The web view maps and toasts the failure; the panel stays as it is.
    } finally {
      setFillingId(null);
    }
  };

  const confirmDelete = async () => {
    const entry = pendingDelete;
    if (!entry || deleting) return;

    setDeleting(true);
    try {
      await onRemove(entry);
    } catch {
      // Toasted by the web view; the confirmation still closes.
    } finally {
      setDeleting(false);
      setPendingDelete(null);
    }
  };

  const canAdd = initialized !== false && !locked;

  return (
    <PopoverContent
      align="end"
      sideOffset={4}
      // While the delete confirmation is up it is a layer of its own: an
      // outside click must not unmount the popover and take the dialog with it.
      // The toolbar's key button is the trigger, so its own press reaches its
      // toggle instead of closing the panel first and being reopened by it.
      onInteractOutside={(event) => {
        if (pendingDelete) {
          event.preventDefault();
          return;
        }
        if (
          event.target instanceof Element &&
          event.target.closest("[data-browser-credentials-trigger]")
        ) {
          event.preventDefault();
        }
      }}
      onEscapeKeyDown={(event) => {
        if (pendingDelete) event.preventDefault();
      }}
      className="flex max-h-[min(28rem,var(--radix-popover-content-available-height,28rem))] w-[min(22rem,calc(100vw-1rem))] max-w-[var(--radix-popover-content-available-width,22rem)] flex-col gap-0 p-0"
    >
      <div className="flex shrink-0 flex-col gap-1 border-b px-3 py-2">
        <div className="flex items-center gap-2">
          <KeyRound className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
          <span className="text-xs font-medium">{t("browser.credentials.title")}</span>
        </div>
        <p className="text-muted-foreground font-mono text-[11px] break-all">{origin}</p>
        {insecure && (
          <p className="text-foreground flex items-start gap-1.5 text-[11px]">
            <ShieldAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0 break-words">{t("browser.credentials.insecure")}</span>
          </p>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-2">
        {initialized === false ? (
          <div className="flex flex-col items-start gap-2 py-2">
            <p className="text-muted-foreground text-xs">
              {t("browser.credentials.notInitialized")}
            </p>
            <Button size="sm" onClick={onManage}>
              {t("browser.credentials.openVault")}
            </Button>
          </div>
        ) : locked ? (
          <div className="flex flex-col items-start gap-2 py-2">
            <p className="text-muted-foreground text-xs">{t("browser.credentials.locked")}</p>
            <Button size="sm" onClick={onUnlock}>
              {t("browser.credentials.unlock")}
            </Button>
          </div>
        ) : loading && entries.length === 0 ? (
          <p role="status" className="text-muted-foreground flex items-center gap-1.5 py-2 text-xs">
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
            {t("browser.common.loading")}
          </p>
        ) : error && entries.length === 0 ? (
          <div role="alert" className="flex flex-col items-start gap-2 py-2">
            <p className="text-foreground flex items-start gap-1.5 text-xs">
              <AlertCircle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 break-words">{error}</span>
            </p>
            <Button variant="outline" size="xs" disabled={loading} onClick={onRetry}>
              {t("browser.common.retry")}
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <p className="text-muted-foreground py-2 text-xs">{t("browser.credentials.empty")}</p>
        ) : (
          <>
            {error && (
              <div
                role="alert"
                className="text-foreground flex items-start gap-2 rounded-md border px-2 py-1.5 text-[11px]"
              >
                <AlertCircle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 break-words">{error}</span>
                <Button
                  variant="outline"
                  size="xs"
                  className="shrink-0"
                  disabled={loading}
                  onClick={onRetry}
                >
                  {t("browser.common.retry")}
                </Button>
              </div>
            )}
            {loading && (
              <p
                role="status"
                className="text-muted-foreground flex items-center gap-1.5 text-[11px]"
              >
                <Loader2 className="size-3 animate-spin" aria-hidden />
                {t("browser.common.loading")}
              </p>
            )}
            <ul className="flex flex-col">
              {entries.map((entry) => {
                const username = entry.username?.trim();
                const entryName = username || entry.label || origin;
                const editLabel = t("browser.credentials.editNamed", { name: entryName });
                const deleteLabel = t("browser.credentials.deleteNamed", { name: entryName });
                return (
                  <li
                    key={entry.id}
                    className="hover:bg-muted/50 flex flex-col gap-1.5 rounded-md px-1 py-1.5"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-medium break-all">
                        {username ? (
                          username
                        ) : (
                          <span className="text-muted-foreground">
                            {t("browser.credentials.usernameUnset")}
                          </span>
                        )}
                      </p>
                      <p
                        className="text-muted-foreground text-[11px] break-words"
                        title={entry.label}
                      >
                        {entry.label}
                      </p>
                      <p className="text-muted-foreground text-[10px] tabular-nums">
                        {formatUpdatedAt(entry.updatedAt, language)}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-0.5">
                      <Button
                        size="xs"
                        className="shrink-0"
                        disabled={fillingId !== null}
                        aria-busy={fillingId === entry.id}
                        onClick={() => void fill(entry)}
                      >
                        {fillingId === entry.id ? (
                          <>
                            <Loader2 className="size-3 animate-spin" aria-hidden />
                            {t("browser.credentials.filling")}
                          </>
                        ) : (
                          t("browser.credentials.fill")
                        )}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={editLabel}
                        title={editLabel}
                        onClick={() => onEdit(entry)}
                      >
                        <Pencil className="size-3.5" aria-hidden />
                      </Button>
                      <span aria-hidden className="bg-border mx-1 h-4 w-px" />
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        className="hover:bg-destructive/10 hover:text-foreground"
                        aria-label={deleteLabel}
                        title={deleteLabel}
                        onClick={() => setPendingDelete(entry)}
                      >
                        <Trash2 className="size-3.5" aria-hidden />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1 border-t px-2 py-2">
        <Button size="sm" className="h-7 flex-1 text-xs" disabled={!canAdd} onClick={onAdd}>
          <Plus className="size-3.5" />
          {t("browser.credentials.add")}
        </Button>
        <Button variant="outline" size="sm" className="h-7 flex-1 text-xs" onClick={onManage}>
          {t("browser.credentials.manage")}
        </Button>
      </div>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(next) => !next && !deleting && setPendingDelete(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("browser.credentials.delete")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("browser.credentials.deleteConfirm", {
                label: pendingDelete?.label || origin,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>
              {t("browser.credentials.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              onClick={(event) => {
                event.preventDefault();
                void confirmDelete();
              }}
            >
              {t("browser.credentials.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PopoverContent>
  );
}
