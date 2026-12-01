import { useState } from "react";
import { ChevronDown, Trash2, X } from "lucide-react";
import type { CleanupWhat } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useBackupCleanup } from "@/hooks/use-backup-cleanup";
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

  const label = (what: CleanupWhat) => t(`backup.cleanup.${LABEL_KEYS[what]}`);

  const confirm = () => {
    const what = pending;
    setPending(null);
    if (what) void cleanup.run(what);
  };

  return (
    <div className="border-border flex shrink-0 flex-col gap-2 border-t px-6 py-3">
      {(cleanup.result || cleanup.error) && (
        <div className="bg-muted/40 flex items-start justify-between gap-2 rounded-md border p-3 text-sm">
          <div className="min-w-0 flex-1 space-y-1">
            {cleanup.error ? (
              <p className="text-destructive">{t(cleanup.error)}</p>
            ) : cleanup.result && cleanup.result.failed.length > 0 ? (
              <details>
                <summary className="text-destructive cursor-pointer font-medium">
                  {t("backup.cleanup.failed")}
                </summary>
                <ul className="text-muted-foreground mt-1 space-y-1 text-xs break-all">
                  {cleanup.result.failed.map((path) => (
                    <li key={path}>{path}</li>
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
            aria-label={t("backup.common.dismiss")}
            onClick={cleanup.dismiss}
          >
            <X />
          </Button>
        </div>
      )}

      <div className="flex justify-end">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="sm" disabled={cleanup.disabled}>
              <Trash2 />
              {t("backup.cleanup.title")}
              <ChevronDown className="opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-48">
            <DropdownMenuItem onSelect={() => setPending("pre-restore")}>
              {label("pre-restore")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setPending("tmp")}>{label("tmp")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setPending("history")}>
              {label("history")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => setPending("all")}>
              {label("all")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pending ? label(pending) : t("backup.cleanup.title")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("backup.cleanup.confirm")}
              {pending === "pre-restore" && ` ${t("backup.cleanup.preRestoreHint")}`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("backup.common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={confirm}
            >
              {t("backup.common.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
