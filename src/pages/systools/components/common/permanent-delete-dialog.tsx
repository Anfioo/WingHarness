import { useRef, type ReactNode } from "react";
import { AlertTriangle, Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type DeleteStat = { label: string; value: string };

type PermanentDeleteDialogProps = {
  open: boolean;
  busy: boolean;
  title: ReactNode;
  description: ReactNode;
  stats?: DeleteStat[];
  preview?: ReactNode;
  extraNotice?: ReactNode;
  /** Request failure kept inside the confirmation so the user can read it and exit. */
  error?: string | null;
  warning: ReactNode;
  cancelLabel: string;
  busyLabel: string;
  confirmLabel: string;
  confirmDisabled?: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
};

/** Confirmation for a permanent, unrecoverable deletion. */
export function PermanentDeleteDialog({
  open,
  busy,
  title,
  description,
  stats,
  preview,
  extraNotice,
  error,
  warning,
  cancelLabel,
  busyLabel,
  confirmLabel,
  confirmDisabled = false,
  onOpenChange,
  onConfirm,
}: PermanentDeleteDialogProps) {
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogContent
        className="flex max-h-[85vh] flex-col sm:max-w-md"
        showCloseButton={!busy}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelRef.current?.focus();
        }}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-start gap-2 break-words">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
          {stats && stats.length > 0 ? (
            <dl className="bg-muted/40 shrink-0 rounded-md border px-3 py-2 text-xs">
              {stats.map((stat) => (
                <div key={stat.label} className="flex items-center justify-between gap-3 py-0.5">
                  <dt className="text-muted-foreground">{stat.label}</dt>
                  <dd className="font-medium tabular-nums">{stat.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}

          {preview}
          {extraNotice}

          {error ? (
            <p
              role="alert"
              className="border-destructive/40 bg-destructive/10 text-foreground flex items-start gap-2 rounded-md border px-3 py-2 text-xs"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{error}</span>
            </p>
          ) : null}
        </div>

        <p className="border-destructive/60 text-foreground flex shrink-0 items-start gap-2 border-l-2 pl-2 text-xs">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{warning}</span>
        </p>

        <DialogFooter className="shrink-0">
          <Button
            ref={cancelRef}
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {cancelLabel}
          </Button>
          <Button variant="destructive" onClick={onConfirm} disabled={busy || confirmDisabled}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
            {busy ? busyLabel : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
