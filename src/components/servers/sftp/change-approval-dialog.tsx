// Approval card for an AI-proposed SFTP change: a git-style before/after diff
// with Apply / Reject. The backend opens the server manager window and waits
// for the answer; nothing reaches the remote host until Apply is confirmed.

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { serverAgentChangeApprove, serverAgentChangePresented } from "@/commands/services/servers";
import type { FileChangeStatus, SftpChange } from "@/commands/services/servers/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { DiffViewer } from "@/features/git/diff/diff-viewer";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { errorText, serverErrorCodeKey } from "@/lib/servers/format";
import { cn } from "@/lib/utils";

const STATUS_STYLE: Record<FileChangeStatus, string> = {
  new: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  modified: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  deleted: "border-destructive/40 bg-destructive/10 text-destructive",
  renamed: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
};

export function SftpChangeDialog({ change, queued }: { change: SftpChange; queued: number }) {
  const { t } = useAppTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const { requestId, expiresAt } = change;

  useEffect(() => {
    setBusy(false);
    setError(null);
  }, [requestId]);

  // Only count time once the card is actually painted and visible.
  useEffect(() => {
    let cancelled = false;
    let frame = requestAnimationFrame(() => {
      if (cancelled) return;
      frame = requestAnimationFrame(() => {
        if (!cancelled && document.visibilityState === "visible") {
          void serverAgentChangePresented(requestId, true).catch(() => {});
        }
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [requestId]);

  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (time >= expiresAt) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);

  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));

  const answer = async (allow: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await serverAgentChangeApprove(requestId, allow);
    } catch (failure) {
      const key = serverErrorCodeKey(failure);
      setError(key ? t(key, { defaultValue: errorText(failure) }) : errorText(failure));
      setBusy(false);
    }
  };

  const diff = change.diff;
  const hasDiff = diff !== null && diff.hunks.length > 0;
  const pathLabel = change.oldPath !== null ? `${change.oldPath} → ${change.path}` : change.path;

  return (
    <Dialog open onOpenChange={() => {}}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[88vh] flex-col gap-3 sm:max-w-4xl"
        onEscapeKeyDown={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 text-sm">
            <span>{t("servers.change.title", { defaultValue: "AI file change" })}</span>
            <span
              className={cn(
                "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium",
                STATUS_STYLE[change.status]
              )}
            >
              {t(`servers.change.status.${change.status}`, {
                defaultValue: change.status,
              })}
            </span>
            <Badge variant="secondary">
              {t(`servers.change.kind.${change.kind}`, { defaultValue: change.kind })}
            </Badge>
            {diff && (
              <span className="text-muted-foreground font-mono text-[11px] tabular-nums">
                <span className="text-emerald-600 dark:text-emerald-400">+{diff.additions}</span>{" "}
                <span className="text-destructive">−{diff.deletions}</span>
              </span>
            )}
          </DialogTitle>
          <DialogDescription className="font-mono text-xs break-all">{pathLabel}</DialogDescription>
        </DialogHeader>

        {diff ? (
          hasDiff ? (
            <div
              ref={scrollRef}
              className="border-border bg-background min-h-40 flex-1 overflow-auto rounded-md border"
            >
              <DiffViewer diff={diff} scrollRef={scrollRef} />
            </div>
          ) : (
            <p className="text-muted-foreground border-border rounded-md border p-4 text-xs">
              {diff.isBinary
                ? t("servers.change.binary", {
                    defaultValue: "The file is not UTF-8 text; no text diff is available.",
                  })
                : t("servers.change.noDiff", { defaultValue: "No textual changes." })}
            </p>
          )
        ) : (
          <p className="text-muted-foreground border-border rounded-md border p-4 text-xs">
            {change.kind === "rename"
              ? t("servers.change.renameHint", {
                  from: change.oldPath ?? "",
                  to: change.path,
                  defaultValue: "Rename {{from}} to {{to}}.",
                })
              : t("servers.change.mkdirHint", {
                  path: change.path,
                  defaultValue: "Create the folder {{path}}.",
                })}
          </p>
        )}

        {error && (
          <p role="alert" className="text-destructive text-xs break-words">
            {error}
          </p>
        )}

        <DialogFooter className="flex-wrap items-center gap-2 sm:justify-between">
          <div className="text-muted-foreground flex items-center gap-2 text-xs tabular-nums">
            <span>
              {busy
                ? t("servers.change.sending", { defaultValue: "Submitting…" })
                : seconds > 0
                  ? t("servers.change.countdown", {
                      seconds,
                      defaultValue: "{{seconds}} s left",
                    })
                  : t("servers.change.timeout", { defaultValue: "Request expired" })}
            </span>
            {queued > 0 && (
              <span>
                {t("servers.change.queued", {
                  count: queued,
                  defaultValue: "{{count}} more waiting",
                })}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !seconds}
              onClick={() => void answer(false)}
            >
              {t("servers.change.deny", { defaultValue: "Reject" })}
            </Button>
            <Button size="sm" disabled={busy || !seconds} onClick={() => void answer(true)}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              {t("servers.change.allow", { defaultValue: "Apply" })}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
