/**
 * The history drawer: Claude Code's own stored sessions for this working
 * directory, newest first. Picking one loads its transcript so the conversation
 * can be continued — the id travels with it, which is what makes the next
 * message a `--resume` of that session rather than a new one.
 *
 * The list is read from disk only when the drawer opens: nothing here is worth
 * paying for on every chat page mount.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { History, Loader2, RotateCw, TriangleAlert } from "lucide-react";
import { listClaudeSessions, loadClaudeSession, type ClaudeSessionSummary } from "@/commands";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/overlays";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { toTranscriptItems } from "@/lib/use-claude/history-items";
import type { TranscriptItem } from "@/lib/use-claude/types";
import { cn } from "@/lib/utils";
import { formatHistoryTime } from "./format";

/** A session restored from disk, ready to seed a fresh chat session with. */
export interface RestoredSession {
  sessionId: string;
  items: TranscriptItem[];
}

export function HistorySheet({
  cwd,
  disabled,
  onRestore,
}: {
  cwd: string;
  disabled: boolean;
  onRestore: (session: RestoredSession) => void;
}) {
  const { t } = useAppTranslation();
  const [open, setOpen] = useState(false);
  const [sessions, setSessions] = useState<ClaudeSessionSummary[]>([]);
  const [dir, setDir] = useState("");
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState("");
  const [openError, setOpenError] = useState<{ id: string; message: string } | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [listAttempt, setListAttempt] = useState(0);
  // Only the newest open attempt may touch the conversation; closing the
  // drawer, unmounting or starting another row invalidates the earlier one.
  const openTokenRef = useRef(0);
  const listTokenRef = useRef(0);

  useEffect(() => {
    return () => {
      openTokenRef.current += 1;
      listTokenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const token = ++listTokenRef.current;
    let cancelled = false;
    setLoading(true);
    setListError("");
    listClaudeSessions(cwd)
      .then((view) => {
        if (cancelled || listTokenRef.current !== token) return;
        setSessions(view.sessions);
        setDir(view.dir);
      })
      .catch((err: unknown) => {
        if (cancelled || listTokenRef.current !== token) return;
        setListError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled && listTokenRef.current === token) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, cwd, listAttempt]);

  const handleOpenStateChange = useCallback((next: boolean) => {
    if (!next) {
      openTokenRef.current += 1;
      setOpeningId(null);
      setOpenError(null);
    }
    setOpen(next);
  }, []);

  const handleOpen = useCallback(
    async (session: ClaudeSessionSummary) => {
      const token = ++openTokenRef.current;
      setOpeningId(session.id);
      setOpenError(null);
      try {
        const loaded = await loadClaudeSession(cwd, session.id);
        if (openTokenRef.current !== token) return;
        setOpen(false);
        onRestore({ sessionId: loaded.sessionId, items: toTranscriptItems(loaded.records) });
      } catch (err: unknown) {
        if (openTokenRef.current !== token) return;
        setOpenError({
          id: session.id,
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        if (openTokenRef.current === token) setOpeningId(null);
      }
    },
    [cwd, onRestore]
  );

  const retryList = useCallback(() => setListAttempt((value) => value + 1), []);

  return (
    <Sheet open={open} onOpenChange={handleOpenStateChange}>
      <SheetTrigger asChild>
        <Button variant="outline" size="sm" disabled={disabled}>
          <History className="size-4" aria-hidden />
          {t("claudeChat.history")}
        </Button>
      </SheetTrigger>
      <SheetContent side="right" className="w-full gap-2 sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{t("claudeChat.history")}</SheetTitle>
          <SheetDescription className="truncate font-mono text-xs" title={dir}>
            {dir}
          </SheetDescription>
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4" aria-busy={loading}>
          {loading ? (
            <div className="flex flex-col gap-3">
              <p className="text-muted-foreground text-xs">{t("claudeChat.historyLoading")}</p>
              {[0, 1, 2].map((row) => (
                <Skeleton key={row} className="h-16 w-full rounded-lg" />
              ))}
            </div>
          ) : listError ? (
            <div role="alert" className="flex flex-col gap-2">
              <p className="text-foreground flex items-start gap-2 text-sm">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1">{t("claudeChat.historyError")}</span>
              </p>
              <p className="text-foreground text-xs break-words">{listError}</p>
              <Button variant="outline" size="xs" className="self-start" onClick={retryList}>
                <RotateCw className="size-3" aria-hidden />
                {t("claudeChat.historyRetry")}
              </Button>
            </div>
          ) : sessions.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t("claudeChat.historyEmpty")}</p>
          ) : (
            <div className="flex flex-col gap-2">
              {sessions.map((session) => {
                const rowError = openError?.id === session.id ? openError : null;
                const rowErrorId = `history-open-error-${session.id}`;
                return (
                  <div key={session.id} className="flex flex-col gap-1">
                    <button
                      type="button"
                      title={session.preview || session.title}
                      disabled={openingId !== null}
                      aria-describedby={rowError ? rowErrorId : undefined}
                      onClick={() => void handleOpen(session)}
                      className={cn(
                        "border-border hover:bg-accent hover:text-accent-foreground focus-visible:outline-foreground flex w-full flex-col gap-1 rounded-lg border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2",
                        "disabled:pointer-events-none disabled:opacity-60"
                      )}
                    >
                      <span className="flex items-start justify-between gap-2">
                        <span className="line-clamp-2 text-sm font-medium" title={session.title}>
                          {session.title}
                        </span>
                        {openingId === session.id && (
                          <Loader2
                            className="text-muted-foreground mt-0.5 size-4 shrink-0 animate-spin"
                            aria-hidden
                          />
                        )}
                      </span>
                      <span className="text-muted-foreground text-xs tabular-nums">
                        {formatHistoryTime(session.modifiedMs)}
                      </span>
                    </button>
                    {rowError && (
                      <div
                        id={rowErrorId}
                        role="alert"
                        className="text-foreground flex flex-wrap items-start gap-x-2 gap-y-1 px-1 text-xs"
                      >
                        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block">{t("claudeChat.historyOpenFailed")}</span>
                          <span className="block break-words">{rowError.message}</span>
                        </span>
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={openingId !== null}
                          onClick={() => void handleOpen(session)}
                        >
                          <RotateCw className="size-3" aria-hidden />
                          {t("claudeChat.historyRetry")}
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
