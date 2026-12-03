import { useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { relaunch } from "@tauri-apps/plugin-process";
import { toast } from "sonner";
import {
  backupCleanup,
  backupErrorKey,
  backupScheduleRestore,
  isBackupError,
  type BackupHistoryEntry,
} from "@/commands";
import { useBackupCreate } from "@/hooks/use-backup-create";
import { useAppTranslation } from "@/hooks/use-app-translation";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CreateProgress } from "@/components/backup/create/create-progress";
import { defaultArchiveName } from "@/components/backup/format";
import { HistoryList } from "@/components/backup/create/history-list";
import { ItemList } from "@/components/backup/create/item-list";
import { PasswordFields } from "@/components/backup/create/password-fields";
import { SecretConfirmDialog } from "@/components/backup/create/secret-confirm-dialog";
import { TierPicker } from "@/components/backup/create/tier-picker";
import { VerifyDialog } from "@/components/backup/create/verify-dialog";

/**
 * The Back up tab: pick a level, adjust the item selection, set a password and
 * a destination, then start. The running task shows its progress and can be
 * cancelled; the finished archives stay below with verify, restore and forget.
 */
export function BackupCreatePage() {
  const { t } = useAppTranslation();
  const create = useBackupCreate();
  const [secretDialogOpen, setSecretDialogOpen] = useState(false);
  const [verifyEntry, setVerifyEntry] = useState<BackupHistoryEntry | null>(null);
  const [restoreEntry, setRestoreEntry] = useState<BackupHistoryEntry | null>(null);
  const [forgetEntry, setForgetEntry] = useState<BackupHistoryEntry | null>(null);

  const chooseOutput = async () => {
    const target = await save({
      defaultPath: defaultArchiveName(),
      filters: [{ name: t("backup.title"), extensions: ["whz"] }],
    });
    if (target) create.setOutputPath(target);
  };

  const begin = () => {
    if (create.requiresSecretConfirm) {
      setSecretDialogOpen(true);
      return;
    }
    void create.start();
  };

  const confirmSecret = () => {
    setSecretDialogOpen(false);
    void create.start({ confirmSecrets: true });
  };

  const confirmRestore = async () => {
    const entry = restoreEntry;
    setRestoreEntry(null);
    if (!entry) return;
    try {
      await backupScheduleRestore(entry.path);
      await relaunch();
    } catch (failure) {
      const key = isBackupError(failure) ? backupErrorKey(failure.code) : "backup.error.internal";
      create.setError(key);
      toast.error(t(key));
    }
  };

  const confirmForget = async () => {
    const entry = forgetEntry;
    setForgetEntry(null);
    if (!entry) return;
    try {
      await backupCleanup({ what: "history", historyId: entry.id });
      await create.refreshHistory();
    } catch (failure) {
      const key = isBackupError(failure) ? backupErrorKey(failure.code) : "backup.error.internal";
      create.setError(key);
      toast.error(t(key));
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 pb-6">
      <TierPicker value={create.tier} onChange={create.setTier} disabled={create.busy} />

      <ItemList
        items={create.items}
        warnings={create.warnings}
        selected={create.selected}
        selectedBytes={create.selectedBytes}
        loading={create.planLoading}
        disabled={create.busy}
        onToggle={create.toggleItem}
      />

      <PasswordFields
        password={create.password}
        confirm={create.confirm}
        onPasswordChange={create.setPassword}
        onConfirmChange={create.setConfirm}
        disabled={create.busy}
      />

      <div className="space-y-1.5">
        <Label htmlFor="backup-output">{t("backup.create.output")}</Label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id="backup-output"
            value={create.outputPath}
            disabled={create.busy}
            placeholder={defaultArchiveName()}
            onChange={(event) => create.setOutputPath(event.target.value)}
          />
          <Button
            type="button"
            variant="outline"
            className="shrink-0"
            disabled={create.busy}
            onClick={() => void chooseOutput()}
          >
            {t("backup.create.choose")}
          </Button>
        </div>
        {!create.outputPath.trim() && (
          <p className="text-muted-foreground text-xs">{t("backup.create.outputRequired")}</p>
        )}
      </div>

      {create.error && <p className="text-destructive text-sm">{t(create.error)}</p>}

      {create.busy ? (
        <CreateProgress
          progress={create.progress}
          cancelling={create.cancelling}
          onCancel={() => void create.cancel()}
        />
      ) : (
        <div className="flex items-center gap-2">
          <Button type="button" disabled={!create.ready} onClick={begin}>
            {t("backup.create.start")}
          </Button>
          <span className="text-muted-foreground text-xs">
            {t("backup.plan.selected", { count: create.selectedCount })}
          </span>
        </div>
      )}

      <HistoryList
        entries={create.history}
        loading={create.historyLoading}
        disabled={create.busy}
        onVerify={setVerifyEntry}
        onRestore={setRestoreEntry}
        onForget={setForgetEntry}
      />

      <SecretConfirmDialog
        open={secretDialogOpen}
        busy={create.busy}
        onOpenChange={setSecretDialogOpen}
        onConfirm={confirmSecret}
      />

      <VerifyDialog entry={verifyEntry} onOpenChange={(open) => !open && setVerifyEntry(null)} />

      <AlertDialog
        open={restoreEntry !== null}
        onOpenChange={(open) => !open && setRestoreEntry(null)}
      >
        <AlertDialogContent className="max-h-[85vh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("backup.restore.title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("backup.restore.restartRequired")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("backup.common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmRestore()}>
              {t("backup.restore.schedule")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={forgetEntry !== null}
        onOpenChange={(open) => !open && setForgetEntry(null)}
      >
        <AlertDialogContent className="max-h-[85vh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("backup.history.forget")}</AlertDialogTitle>
            <AlertDialogDescription>{t("backup.history.confirmForget")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("backup.common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmForget()}>
              {t("backup.history.forget")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
