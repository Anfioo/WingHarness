import { useEffect, useRef, useState } from "react";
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
} from "@/components/overlays";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatBytes, formatDateTime } from "../format";
import { ErrorNote } from "../error-note";

type VerifyDialogProps = {
  entry: BackupHistoryEntry | null;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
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
export function VerifyDialog({ entry, onOpenChange, onCloseAutoFocus }: VerifyDialogProps) {
  const { t, language } = useAppTranslation();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BackupVerifyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  useEffect(() => {
    // A new entry (or closing) invalidates any request still in flight.
    requestId.current += 1;
    setPassword("");
    setResult(null);
    setError(null);
    setBusy(false);
  }, [entry]);

  const run = async () => {
    if (!entry || busy) return;
    const id = ++requestId.current;
    setBusy(true);
    setError(null);
    try {
      const next = await backupVerify({
        path: entry.path,
        password: password ? password : null,
      });
      if (requestId.current !== id) return;
      setResult(next);
    } catch (failure) {
      if (requestId.current !== id) return;
      setResult(null);
      setError(isBackupError(failure) ? backupErrorKey(failure.code) : "backup.error.internal");
    } finally {
      if (requestId.current === id) setBusy(false);
    }
  };

  return (
    <Dialog
      open={entry !== null}
      onOpenChange={(next) => {
        // A verification in flight owns the dialog until it settles.
        if (!next && busy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        showCloseButton={!busy}
        className="flex max-h-[85vh] flex-col"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{t("backup.verify.title")}</DialogTitle>
          <DialogDescription className="font-mono text-xs break-all select-text">
            {entry?.path}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          <div className="space-y-1.5">
            <Label htmlFor="backup-verify-password">{t("backup.password.label")}</Label>
            <Input
              id="backup-verify-password"
              type="password"
              autoComplete="off"
              value={password}
              disabled={busy}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "backup-verify-error" : undefined}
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
          {error && (
            <ErrorNote id="backup-verify-error" alert>
              {t(error)}
            </ErrorNote>
          )}
        </div>

        <DialogFooter className="shrink-0">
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
