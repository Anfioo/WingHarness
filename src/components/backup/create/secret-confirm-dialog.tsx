import { useEffect, useState } from "react";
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

/** The word the user has to type before a full-tier archive may be written. */
export const SECRET_CONFIRM_WORD = "INCLUDE";

type SecretConfirmDialogProps = {
  open: boolean;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  onCloseAutoFocus?: (event: Event) => void;
};

/**
 * The second confirmation a full-tier archive needs: an explicit tick and the
 * INCLUDE word. The backend rejects a create that lacks `confirmSecrets`; this
 * dialog is what makes the user state that intent.
 */
export function SecretConfirmDialog({
  open,
  busy,
  onOpenChange,
  onConfirm,
  onCloseAutoFocus,
}: SecretConfirmDialogProps) {
  const { t } = useAppTranslation();
  const [acknowledged, setAcknowledged] = useState(false);
  const [word, setWord] = useState("");

  useEffect(() => {
    if (!open) {
      setAcknowledged(false);
      setWord("");
    }
  }, [open]);

  const satisfied = acknowledged && word.trim() === SECRET_CONFIRM_WORD;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader className="shrink-0">
          <DialogTitle>{t("backup.confirm.title")}</DialogTitle>
          <DialogDescription>{t("backup.confirm.body")}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="accent-primary mt-0.5 size-4 shrink-0"
              checked={acknowledged}
              disabled={busy}
              onChange={(event) => setAcknowledged(event.target.checked)}
            />
            {t("backup.confirm.acknowledge")}
          </label>
          <div className="space-y-1.5">
            <Label htmlFor="backup-confirm-word">{t("backup.confirm.typeInclude")}</Label>
            <Input
              id="backup-confirm-word"
              value={word}
              autoComplete="off"
              placeholder={SECRET_CONFIRM_WORD}
              disabled={busy}
              onChange={(event) => setWord(event.target.value)}
            />
          </div>
        </div>
        <DialogFooter className="shrink-0">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {t("backup.common.cancel")}
          </Button>
          <Button type="button" disabled={busy || !satisfied} onClick={onConfirm}>
            {t("backup.confirm.action")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
