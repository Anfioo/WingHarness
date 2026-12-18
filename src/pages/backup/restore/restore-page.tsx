import { useState } from "react";
import { AlertTriangle, Check, Loader2, RotateCw, X } from "lucide-react";
import { backupErrorKey, type BackupError } from "@/commands";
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
import { RestorePackagePicker } from "@/components/backup/restore/restore-package-picker";
import { RestorePasswordForm } from "@/components/backup/restore/restore-password-form";
import { RestorePreflightList } from "@/components/backup/restore/restore-preflight-list";
import { RestoreProgress } from "@/components/backup/restore/restore-progress";
import { RestoreReport } from "@/components/backup/restore/restore-report";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useBackupRestore, type RestorePhase } from "@/hooks/use-backup-restore";
import { cn } from "@/lib/utils";
import { focusActiveHeading, useDialogReturnFocus } from "@/lib/dialog-return-focus";

type RestoreDialog = "schedule" | "apply" | "cancelRestore" | null;

/** The wizard's five stages, indexed by `stepOf`. */
function stepOf(phase: RestorePhase): number {
  switch (phase) {
    case "password":
      return 0;
    case "preflight":
      return 1;
    case "confirm":
      return 2;
    case "applying":
      return 3;
    case "report":
      return 4;
    default:
      return -1;
  }
}

function RestoreError({ error, onDismiss }: { error: BackupError; onDismiss: () => void }) {
  const { t } = useAppTranslation();

  return (
    <div
      id="backup-restore-error"
      role="alert"
      className="border-destructive/40 bg-destructive/5 text-foreground flex items-start gap-2 rounded-lg border p-3 text-sm"
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p>{t(backupErrorKey(error.code))}</p>
        {/* The detail can repeat technical paths; a bad password has none worth showing. */}
        {error.detail && error.code !== "wrong-password" && (
          <p className="text-xs break-all opacity-80">{error.detail}</p>
        )}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={t("backup.common.dismiss")}
        onClick={onDismiss}
      >
        <X />
      </Button>
    </div>
  );
}

function RestoreSteps({ active }: { active: number }) {
  const { t } = useAppTranslation();
  const labels = [
    t("backup.verify.decrypt"),
    t("backup.status.phase.preflight"),
    t("backup.common.confirm"),
    t("backup.status.phase.apply"),
    t("backup.common.done"),
  ];

  return (
    <ol
      className="flex flex-wrap items-center gap-1.5 text-xs"
      aria-label={t("backup.restore.title")}
    >
      {labels.map((label, index) => {
        const state = index < active ? "done" : index === active ? "current" : "todo";
        return (
          <li
            key={label}
            aria-current={state === "current" ? "step" : undefined}
            className={cn(
              "flex min-w-0 items-center gap-1.5 rounded-full border px-2.5 py-1 whitespace-normal",
              state === "current" && "border-primary bg-primary/10 text-foreground font-medium",
              state === "done" && "text-muted-foreground",
              state === "todo" && "text-muted-foreground"
            )}
          >
            {state === "done" ? (
              <Check className="size-3.5 shrink-0" aria-hidden />
            ) : (
              <span className="text-[10px] tabular-nums">{index + 1}</span>
            )}
            {label}
            {state === "done" && <span className="sr-only">{t("backup.steps.completed")}</span>}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The Restore tab, in both of its lives.
 *
 * In normal mode it is one tab of the backup window: pick an archive, read its
 * header and schedule the pre-init restore. In restore mode the app booted with
 * a pending archive and this page *is* the window: password, dry run, confirm,
 * apply, report. The mode is read from the backend; the prop is only a hint
 * from the shell for the first paint.
 */
export function BackupRestorePage({ restoreMode = false }: { restoreMode?: boolean }) {
  const { t } = useAppTranslation();
  const restore = useBackupRestore(restoreMode);
  const [dialog, setDialog] = useState<RestoreDialog>(null);
  const dialogFocus = useDialogReturnFocus();

  const openDialog = (next: RestoreDialog) => {
    dialogFocus.remember();
    setDialog(next);
  };

  if (restore.loading) {
    return (
      <div className="mx-auto flex w-full max-w-3xl items-center gap-2 py-10">
        <Loader2 className="text-muted-foreground size-4 animate-spin" />
        <span className="text-muted-foreground text-sm">{t("backup.loading")}</span>
      </div>
    );
  }

  const error = restore.error ? (
    <RestoreError error={restore.error} onDismiss={restore.dismissError} />
  ) : null;

  const selectedTitles = restore.preflight
    ? restore.preflight.items
        .filter((item) => item.required || restore.selectedIds.includes(item.id))
        .map((item) => t(`backup.item.${item.id}.title`, { defaultValue: item.id }))
        .join(", ")
    : "";

  const dialogContent =
    dialog === "schedule"
      ? {
          title: t("backup.restore.schedule"),
          description: t("backup.restore.scheduled"),
          actionLabel: t("backup.restore.scheduleAction"),
          cancelLabel: t("backup.common.cancel"),
          action: () => void restore.schedule(),
          destructive: false,
        }
      : dialog === "apply"
        ? {
            title: t("backup.apply.confirm"),
            description: t("backup.apply.replaceNote"),
            actionLabel: t("backup.apply.action"),
            cancelLabel: t("backup.common.cancel"),
            action: () => void restore.apply(),
            destructive: true,
          }
        : dialog === "cancelRestore"
          ? {
              title: t("backup.restore.cancelRestore"),
              description: t("backup.restore.confirmCancel"),
              actionLabel: t("backup.restore.cancelRestoreAction"),
              cancelLabel: t("backup.common.back"),
              action: () => void restore.cancelRestore(),
              destructive: true,
            }
          : null;

  let body;
  if (!restore.restoreMode) {
    body = (
      <RestorePackagePicker
        packagePath={restore.packagePath}
        header={restore.header}
        busy={restore.busy}
        pendingPath={restore.status?.pendingPath ?? null}
        onPick={() => void restore.pickPackage()}
        onSchedule={() => openDialog("schedule")}
        onCancelScheduled={() => void restore.cancelScheduled()}
        onRestart={restore.restart}
      />
    );
  } else {
    const active = stepOf(restore.phase);
    const showPassword =
      restore.phase === "password" ||
      restore.phase === "preflight" ||
      (restore.phase === "confirm" && !restore.preflight);

    body = (
      <div className="space-y-4">
        <div className="space-y-2">
          <h2 className="text-base font-semibold">{t("backup.restore.title")}</h2>
          {restore.packagePath && (
            <p className="text-muted-foreground font-mono text-xs break-all select-text">
              {restore.packagePath}
            </p>
          )}
          {active >= 0 && <RestoreSteps active={active} />}
        </div>

        {error}

        {restore.phase === "idle" && (
          <div className="space-y-3 rounded-lg border p-4">
            <p className="text-sm">{t("backup.restore.noPending")}</p>
            <Button type="button" size="sm" onClick={restore.restart}>
              <RotateCw />
              {t("backup.common.restart")}
            </Button>
          </div>
        )}

        {showPassword && (
          <RestorePasswordForm
            password={restore.password}
            onChange={restore.setPassword}
            onSubmit={() => void restore.verifyPassword()}
            busy={restore.busy}
            invalid={restore.error?.code === "wrong-password"}
            describedBy={
              restore.error?.code === "wrong-password" ? "backup-restore-error" : undefined
            }
          />
        )}

        {restore.phase === "confirm" && restore.preflight && (
          <RestorePreflightList
            preflight={restore.preflight}
            selectedIds={restore.selectedIds}
            onToggle={restore.toggleSelected}
            onConfirm={() => openDialog("apply")}
            busy={restore.busy}
          />
        )}

        {restore.phase === "applying" && (
          <RestoreProgress
            progress={restore.progress}
            cancelling={restore.cancelling}
            onCancel={() => void restore.cancelApply()}
          />
        )}

        {restore.phase === "report" && restore.report && (
          <RestoreReport report={restore.report} onRestart={restore.restart} />
        )}

        {restore.phase !== "idle" && restore.phase !== "applying" && restore.phase !== "report" && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            disabled={restore.busy}
            onClick={() => openDialog("cancelRestore")}
          >
            {t("backup.restore.cancelRestore")}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl">
      {!restore.restoreMode && error}
      {body}

      <AlertDialog
        open={dialogContent !== null}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        {dialogContent && (
          <AlertDialogContent
            className="flex max-h-[85vh] flex-col"
            onCloseAutoFocus={dialogFocus.restore(() => focusActiveHeading())}
          >
            <AlertDialogHeader className="shrink-0">
              <AlertDialogTitle>{dialogContent.title}</AlertDialogTitle>
            </AlertDialogHeader>
            <AlertDialogDescription className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
              <span className="block">{dialogContent.description}</span>
              {dialog === "schedule" && (
                <span className="block">{t("backup.apply.replaceNote")}</span>
              )}
              {dialog === "schedule" && restore.packagePath && (
                <span className="block font-mono text-xs break-all select-text">
                  {t("backup.common.archivePath", { path: restore.packagePath })}
                </span>
              )}
              {dialog === "apply" && restore.packagePath && (
                <span className="block font-mono text-xs break-all select-text">
                  {t("backup.common.archivePath", { path: restore.packagePath })}
                </span>
              )}
              {dialog === "apply" && selectedTitles && (
                <span className="block">
                  {t("backup.restore.selectedSummary", { items: selectedTitles })}
                </span>
              )}
            </AlertDialogDescription>
            <AlertDialogFooter className="shrink-0">
              <AlertDialogCancel>{dialogContent.cancelLabel}</AlertDialogCancel>
              <AlertDialogAction
                className={
                  dialogContent.destructive ? buttonVariants({ variant: "destructive" }) : undefined
                }
                onClick={dialogContent.action}
              >
                {dialogContent.actionLabel}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </div>
  );
}
