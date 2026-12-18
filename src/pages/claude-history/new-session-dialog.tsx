/**
 * Names a copy before it is written.
 *
 * Both copy kinds land here: a clone of the whole session and a fork at one of
 * its messages. The name is the only thing the user chooses — the backend falls
 * back to "<source> (copy|branch)" when it is left empty, and never touches the
 * original.
 */

import { useCallback, useRef, useState } from "react";
import { Loader2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { cloneClaudeSession, forkClaudeSession, type ClaudeNewSession } from "@/commands";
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
import { useAppTranslation } from "@/hooks/use-app-translation";

/** What the user asked for, held until the copy is named and made. */
export interface CopyRequest {
  kind: "clone" | "fork";
  /** The message a fork leaves from. */
  forkUuid?: string;
  defaultTitle: string;
}

export function NewSessionDialog({
  request,
  project,
  sessionId,
  onClose,
  onCreated,
}: {
  request: CopyRequest;
  project: string;
  sessionId: string;
  onClose: () => void;
  onCreated: (session: ClaudeNewSession, title: string) => void;
}) {
  const { t } = useAppTranslation();
  const [title, setTitle] = useState(request.defaultTitle);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const busyRef = useRef(false);
  const composingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const errorId = "new-session-error";

  const submit = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    const label = title.trim() || request.defaultTitle;
    setBusy(true);
    setError("");
    try {
      const created =
        request.kind === "clone"
          ? await cloneClaudeSession(project, sessionId, label)
          : await forkClaudeSession(project, sessionId, request.forkUuid ?? "", label);
      toast.success(t("claudeHistory.copyDone"), {
        description: t(
          request.kind === "clone" ? "claudeHistory.cloneDoneBody" : "claudeHistory.forkDoneBody",
          { title: label }
        ),
        descriptionClassName: "break-words",
      });
      onCreated(created, label);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [onCreated, project, request, sessionId, t, title]);

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="sm:max-w-md"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
          inputRef.current?.select();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t(request.kind === "clone" ? "claudeHistory.clone" : "claudeHistory.fork")}
          </DialogTitle>
          <DialogDescription>
            {t(
              request.kind === "clone"
                ? "claudeHistory.cloneDescription"
                : "claudeHistory.forkDescription"
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2">
          <Label htmlFor="new-session-title">{t("claudeHistory.nameLabel")}</Label>
          <Input
            ref={inputRef}
            id="new-session-title"
            value={title}
            autoFocus
            disabled={busy}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => setTitle(event.target.value)}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              // Confirming an IME candidate with Enter is not a submit.
              if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) {
                return;
              }
              event.preventDefault();
              void submit();
            }}
          />
          {error && (
            <div
              id={errorId}
              role="alert"
              className="text-foreground flex items-start gap-2 text-xs"
            >
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 break-words">{error}</span>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {t("claudeHistory.cancel")}
          </Button>
          <Button onClick={() => void submit()} disabled={busy}>
            {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
            {busy
              ? t("claudeHistory.creating")
              : t(request.kind === "clone" ? "claudeHistory.clone" : "claudeHistory.fork")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
