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
import { ErrorNote } from "@/components/vault/error-note";

type ImportCsvDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after a successful import so the page reloads `vault_list`. */
  onImported: () => void;
  onCloseAutoFocus?: (event: Event) => void;
};

/**
 * Importing a browser's plaintext CSV password export.
 *
 * The picker returns a path and the command reads the file, so no password
 * ever passes through this window. The report is counts only — no account is
 * echoed back — and a lock refusal refreshes the page and closes the dialog,
 * handing it back to `VaultLockedView`.
 */
export function ImportCsvDialog({
  open,
  onOpenChange,
  onImported,
  onCloseAutoFocus,
}: ImportCsvDialogProps) {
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
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[85vh] flex-col overflow-y-auto"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{t("browser.credentials.importTitle")}</DialogTitle>
          <DialogDescription>{t("browser.credentials.importDescription")}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {report && (
            <div className="space-y-1 text-sm">
              <p className="font-medium tabular-nums">
                {t("vault.import.summary", {
                  total: report.total,
                  imported: report.imported,
                })}
              </p>
              <p className="text-muted-foreground text-xs tabular-nums">
                {t("vault.import.details", {
                  present: report.alreadyPresent,
                  duplicate: report.duplicateInFile,
                  invalidUrl: report.invalidUrl,
                  invalidRow: report.invalidRow,
                })}
              </p>
              {report.truncated && (
                <p className="border-border text-muted-foreground mt-2 border-t pt-2 text-xs">
                  {t("browser.credentials.importTruncated")}
                </p>
              )}
            </div>
          )}
          {error && <ErrorNote alert>{t(error)}</ErrorNote>}
        </div>
        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("browser.credentials.close")}
          </Button>
          <Button onClick={() => void choose()} disabled={busy}>
            {busy ? (
              <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
            ) : (
              <FileUp />
            )}
            {t("browser.credentials.importPick")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
