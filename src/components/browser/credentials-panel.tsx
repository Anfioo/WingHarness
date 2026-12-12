import { useState } from "react";
import { KeyRound, Loader2, Pencil, Plus, ShieldAlert, Trash2 } from "lucide-react";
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
      className="w-80 gap-0 p-0"
    >
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <KeyRound className="text-muted-foreground size-3.5 shrink-0" />
        <span className="shrink-0 text-xs font-medium">{t("browser.credentials.title")}</span>
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-right font-mono text-[11px]">
          {origin}
        </span>
      </div>

      <div className="flex max-h-80 flex-col gap-2 overflow-y-auto px-3 py-2">
        {insecure && (
          <p className="text-muted-foreground flex items-start gap-1.5 text-[11px]">
            <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
            {t("browser.credentials.insecure")}
          </p>
        )}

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
        ) : loading ? (
          <p className="text-muted-foreground flex items-center gap-1.5 py-2 text-xs">
            <Loader2 className="size-3.5 animate-spin" />
          </p>
        ) : entries.length === 0 ? (
          <p className="text-muted-foreground py-2 text-xs">{t("browser.credentials.empty")}</p>
        ) : (
          <ul className="flex flex-col">
            {entries.map((entry) => (
              <li
                key={entry.id}
                className="hover:bg-muted/50 flex items-start gap-2 rounded-md px-1 py-1.5"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium">
                    {entry.username?.trim()
                      ? entry.username
                      : t("browser.credentials.usernamePlaceholder")}
                  </p>
                  <p className="text-muted-foreground truncate text-[11px]">
                    {entry.label} · {formatUpdatedAt(entry.updatedAt, language)}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-0.5">
                  <Button
                    size="sm"
                    className="h-6 px-2 text-xs"
                    disabled={fillingId !== null}
                    onClick={() => void fill(entry)}
                  >
                    {fillingId === entry.id ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      t("browser.credentials.fill")
                    )}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-1.5"
                    aria-label={t("browser.credentials.edit")}
                    title={t("browser.credentials.edit")}
                    onClick={() => onEdit(entry)}
                  >
                    <Pencil className="size-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-1.5"
                    aria-label={t("browser.credentials.delete")}
                    title={t("browser.credentials.delete")}
                    onClick={() => setPendingDelete(entry)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex items-center gap-1 border-t px-2 py-2">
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
