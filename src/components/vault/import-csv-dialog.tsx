import { useEffect, useState } from "react";
import { FileUp, Loader2 } from "lucide-react";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { browser as browserCommands, type CsvImportReport } from "@/commands";
import { browserErrorKeyOf } from "@/hooks/use-browser-credentials";
import { isVaultLocked } from "@/hooks/use-vault-unlock";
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

type ImportCsvDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after a successful import so the page reloads `vault_list`. */
  onImported: () => void;
};

/**
 * Importing a browser's plaintext CSV password export.
 *
 * The picker returns a path and the command reads the file, so no password
 * ever passes through this window. The report is counts only — no account is
 * echoed back — and a lock refusal refreshes the page and closes the dialog,
 * handing it back to `VaultLockedView`.
 */
export function ImportCsvDialog({ open, onOpenChange, onImported }: ImportCsvDialogProps) {
  const { t } = useAppTranslation();
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<CsvImportReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setBusy(false);
    setReport(null);
    setError(null);
  }, [open]);

  const choose = async () => {
    const path = await pickFile({
      multiple: false,
      directory: false,
      filters: [{ name: "CSV", extensions: ["csv"] }],
    });
    if (typeof path !== "string") return;

    setBusy(true);
    setError(null);
    setReport(null);
    try {
      const result = await browserCommands.importCredentialsCsv(path);
      setReport(result);
      onImported();
    } catch (failure) {
      if (isVaultLocked(failure)) {
        onImported();
        onOpenChange(false);
        return;
      }
      setError(browserErrorKeyOf(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("browser.credentials.importTitle")}</DialogTitle>
          <DialogDescription>{t("browser.credentials.importDescription")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {report && (
            <div className="space-y-1 text-sm">
              <p>
                {t("browser.credentials.importReport", {
                  total: report.total,
                  imported: report.imported,
                  present: report.alreadyPresent,
                  duplicate: report.duplicateInFile,
                  invalidUrl: report.invalidUrl,
                  invalidRow: report.invalidRow,
                })}
              </p>
              {report.truncated && (
                <p className="text-muted-foreground">{t("browser.credentials.importTruncated")}</p>
              )}
            </div>
          )}
          {error && <p className="text-destructive text-sm">{t(error)}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("browser.credentials.cancel")}
          </Button>
          <Button onClick={() => void choose()} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : <FileUp />}
            {t("browser.credentials.importPick")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
