import { useEffect, useState } from "react";
import {
  backupErrorKey,
  backupVerify,
  isBackupError,
  type BackupHistoryEntry,
  type BackupVerifyResult,
} from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatBytes, formatDateTime } from "../format";

type VerifyDialogProps = {
  entry: BackupHistoryEntry | null;
  onOpenChange: (open: boolean) => void;
};

/** The archive summary returned once the header — or manifest — was read. */
function Summary({ result, language }: { result: BackupVerifyResult; language: string }) {
  const { t } = useAppTranslation();
  const manifest = result.manifest;

  return (
    <div className="space-y-1 rounded-md border p-3 text-sm">
      <div className="text-sm font-medium">{t("backup.verify.summary")}</div>
      {manifest ? (
        <dl className="text-muted-foreground grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
          <dt>{t("backup.verify.version")}</dt>
          <dd>{manifest.app.version}</dd>
          <dt>{t("backup.verify.identifier")}</dt>
          <dd className="break-all">{manifest.app.identifier}</dd>
          <dt>{t("backup.verify.created")}</dt>
          <dd>{formatDateTime(manifest.createdAt, language)}</dd>
          <dt>{t("backup.verify.items")}</dt>
          <dd>{manifest.totals.items}</dd>
          <dt>{t("backup.verify.files")}</dt>
          <dd>{manifest.totals.files}</dd>
          <dt>{t("backup.verify.bytes")}</dt>
          <dd>{formatBytes(manifest.totals.bytes)}</dd>
        </dl>
      ) : (
        <div className="text-muted-foreground space-y-0.5 text-xs">
          <p>{t("backup.verify.headerOnly")}</p>
          <p>
            {t("backup.verify.bytes")}: {formatBytes(result.header.archiveSize)}
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * Verify one archive from the history: read the header, and when a password is
 * given, decrypt the manifest and show what it holds.
 */
export function VerifyDialog({ entry, onOpenChange }: VerifyDialogProps) {
  const { t, language } = useAppTranslation();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BackupVerifyResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPassword("");
    setResult(null);
    setError(null);
  }, [entry]);

  const run = async () => {
    if (!entry || busy) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await backupVerify({ path: entry.path, password: password ? password : null }));
    } catch (failure) {
      setResult(null);
      setError(isBackupError(failure) ? backupErrorKey(failure.code) : "backup.error.internal");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={entry !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("backup.verify.title")}</DialogTitle>
          <DialogDescription className="break-all">{entry?.path}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="backup-verify-password">{t("backup.password.label")}</Label>
            <Input
              id="backup-verify-password"
              type="password"
              autoComplete="off"
              value={password}
              disabled={busy}
              onChange={(event) => setPassword(event.target.value)}
            />
            <p className="text-muted-foreground text-xs">{t("backup.verify.headerOnly")}</p>
          </div>

          {result && <Summary result={result} language={language} />}
          {result && (
            <p className="text-sm text-emerald-600 dark:text-emerald-400">
              {t("backup.verify.ok")}
            </p>
          )}
          {error && <p className="text-destructive text-sm">{t(error)}</p>}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {t("backup.common.close")}
          </Button>
          <Button type="button" disabled={busy} onClick={() => void run()}>
            {password ? t("backup.verify.decrypt") : t("backup.verify.headerOnly")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
