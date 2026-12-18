import { useRef, useState } from "react";
import { AlertTriangle, ChevronDown, Trash2, X } from "lucide-react";
import type { CleanupWhat } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useBackupCleanup } from "@/hooks/use-backup-cleanup";
import { useDialogReturnFocus } from "@/lib/dialog-return-focus";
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
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ErrorNote } from "../error-note";

/** The i18n label under `backup.cleanup.` for each class of leftovers. */
const LABEL_KEYS: Record<CleanupWhat, string> = {
  "pre-restore": "preRestore",
  tmp: "tmp",
  history: "history",
  all: "all",
};

/**
 * The footer entry that removes `.whbak-*` copies, stale scratch directories
 * and history rows.
 *
 * Every action asks first. The result stays visible below the button: a done
 * line, or the failed paths in a list the user can expand. The menu is disabled
 * while a backup task runs and, in restore mode, until the restore report
 * exists — before that the `.whbak` copies are the rollback material.
 */
export function BackupCleanupButton() {
  const { t } = useAppTranslation();
  const cleanup = useBackupCleanup();
  const [pending, setPending] = useState<CleanupWhat | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogFocus = useDialogReturnFocus();

  const label = (what: CleanupWhat) => t(`backup.cleanup.${LABEL_KEYS[what]}`);
  const actionLabel = (what: CleanupWhat) => t(`backup.cleanup.${LABEL_KEYS[what]}Action`);

  const open = (what: CleanupWhat) => {
    dialogFocus.remember(triggerRef.current);
    setPending(what);
  };

  const confirm = () => {
    const what = pending;
    setPending(null);
    if (what) void cleanup.run(what);
  };

  return (
    <div className="border-border flex shrink-0 flex-col gap-2 border-t px-6 py-3">
      {(cleanup.result || cleanup.error) && (
        <div className="bg-muted/40 mx-auto flex w-full max-w-3xl items-start justify-between gap-2 rounded-md p-3 text-sm">
          <div className="min-w-0 flex-1 space-y-1">
            {cleanup.error ? (
              <ErrorNote alert>{t(cleanup.error)}</ErrorNote>
            ) : cleanup.result && cleanup.result.failed.length > 0 ? (
              <details>
                <summary className="text-foreground focus-visible:outline-foreground cursor-pointer rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2">
                  <span className="inline-flex items-center gap-1.5">
                    <AlertTriangle className="size-4 shrink-0" aria-hidden />
                    {t("backup.cleanup.failedCount", { count: cleanup.result.failed.length })}
                  </span>
                </summary>
                <ul className="text-muted-foreground mt-1 max-h-[25vh] space-y-1 overflow-y-auto pr-2 text-xs [overflow-wrap:anywhere]">
                  {cleanup.result.failed.map((path) => (
                    <li key={path} className="font-mono select-text">
                      {path}
                    </li>
                  ))}
                </ul>
              </details>
            ) : (
              <p className="font-medium">{t("backup.cleanup.done")}</p>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="shrink-0"
            aria-label={t("backup.common.dismiss")}
            onClick={cleanup.dismiss}
          >
            <X />
          </Button>
        </div>
      )}

      <div className="mx-auto flex w-full max-w-3xl justify-end">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              ref={triggerRef}
              type="button"
              variant="outline"
              size="sm"
              disabled={cleanup.disabled}
            >
              <Trash2 />
              {t("backup.cleanup.title")}
              <ChevronDown className="opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-48">
            <DropdownMenuItem onSelect={() => open("pre-restore")}>
              {label("pre-restore")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => open("tmp")}>{label("tmp")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => open("history")}>{label("history")}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => open("all")}>
              {label("all")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent
          className="flex max-h-[85vh] flex-col"
          onCloseAutoFocus={dialogFocus.restore(() => triggerRef.current)}
        >
          <AlertDialogHeader className="shrink-0">
            <AlertDialogTitle>
              {pending ? label(pending) : t("backup.cleanup.title")}
            </AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogDescription className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
            <span className="block">{t("backup.cleanup.confirm")}</span>
            {pending === "pre-restore" && (
              <span className="block">{t("backup.cleanup.preRestoreHint")}</span>
            )}
          </AlertDialogDescription>
          <AlertDialogFooter className="shrink-0">
            <AlertDialogCancel>{t("backup.common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={confirm}
            >
              {pending ? actionLabel(pending) : t("backup.common.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
