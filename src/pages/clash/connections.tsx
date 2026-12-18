import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Ban,
  ChevronDown,
  Loader2,
  PowerOff,
  RefreshCw,
  TriangleAlert,
  Unplug,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  clashConnectionClose,
  clashConnections,
  clashConnectionsCloseAll,
  type ClashConnection,
  type ClashConnectionsView,
} from "@/commands";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { Empty, IconButton, Loading, StaleNote, errorText, formatBytes } from "./shared";

/** The core pushes nothing, so the page asks. Two seconds is the pace the
 *  official dashboard uses and is cheap enough to leave running. */
const POLL_MS = 2000;

export function ConnectionsTab({ running }: { running: boolean | null }) {
  const { t } = useAppTranslation();

  const [view, setView] = useState<ClashConnectionsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmCloseAll, setConfirmCloseAll] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const mounted = useRef(true);
  const refreshRef = useRef<HTMLButtonElement>(null);
  const closeAllTriggerRef = useRef<HTMLButtonElement | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await clashConnections();
      if (!mounted.current) return;
      setView(next);
      setError(null);
      setUpdatedAt(Date.now());
    } catch (cause) {
      if (!mounted.current) return;
      // Keep the last rows on screen and flag them as stale.
      setError(errorText(cause));
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => {
      mounted.current = false;
      window.clearInterval(timer);
    };
  }, [load]);

  const close = useCallback(
    async (connection: ClashConnection) => {
      try {
        await clashConnectionClose(connection.id);
        await load();
      } catch (cause) {
        toast.error(errorText(cause));
      }
    },
    [load]
  );

  const closeAll = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setCloseError(null);
    try {
      await clashConnectionsCloseAll();
      setConfirmCloseAll(false);
      toast.success(t("clash.conn.closedAll"));
      await load();
      // Once no connection remains the dialog trigger is disabled; hand focus
      // to the refresh action so the keyboard still has a landing spot.
      window.setTimeout(() => refreshRef.current?.focus(), 0);
    } catch (cause) {
      // Keep the confirmation open so the action can be retried.
      setCloseError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }, [busy, load, t]);

  const connections = view?.connections ?? [];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-xs">
        <span className="bg-muted/60 text-foreground flex items-center gap-1 rounded px-1.5 py-0.5 font-mono tabular-nums">
          <ArrowUp aria-hidden="true" className="text-muted-foreground size-3.5" />
          {view ? formatBytes(view.uploadTotal) : "—"}
        </span>
        <span className="bg-muted/60 text-foreground flex items-center gap-1 rounded px-1.5 py-0.5 font-mono tabular-nums">
          <ArrowDown aria-hidden="true" className="text-muted-foreground size-3.5" />
          {view ? formatBytes(view.downloadTotal) : "—"}
        </span>
        <span className="text-muted-foreground tabular-nums">
          {view === null ? "—" : t("clash.conn.count", { count: connections.length })}
        </span>
        {error && view && <StaleNote updatedAt={updatedAt} error={error} />}
        <div className="ml-auto flex items-center gap-2">
          <Button ref={refreshRef} size="sm" variant="outline" onClick={() => void load()}>
            <RefreshCw aria-hidden="true" className="size-3.5" />
            {t("clash.actions.refresh")}
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={busy || !view || connections.length === 0}
            onClick={(event) => {
              closeAllTriggerRef.current = event.currentTarget;
              setCloseError(null);
              setConfirmCloseAll(true);
            }}
          >
            <Ban aria-hidden="true" className="size-3.5" />
            {t("clash.conn.closeAll")}
          </Button>
        </div>
      </div>

      <div className="@container min-h-0 flex-1 overflow-auto">
        {error && !view ? (
          <Empty
            icon={PowerOff}
            text={running === false ? t("clash.conn.offline") : error}
            action={
              <Button size="sm" variant="outline" onClick={() => void load()}>
                {t("clash.actions.retry")}
              </Button>
            }
          />
        ) : view === null ? (
          <Loading text={t("clash.conn.loading")} />
        ) : connections.length === 0 ? (
          <Empty icon={Unplug} text={t("clash.conn.empty")} />
        ) : (
          connections.map((connection) => (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              onClose={() => void close(connection)}
            />
          ))
        )}
      </div>

      <AlertDialog
        open={confirmCloseAll}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setConfirmCloseAll(false);
            setCloseError(null);
          }
        }}
      >
        <AlertDialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = closeAllTriggerRef.current;
            closeAllTriggerRef.current = null;
            if (trigger?.isConnected && !trigger.disabled) trigger.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("clash.conn.closeAll")}</AlertDialogTitle>
            <AlertDialogDescription>{t("clash.conn.confirmCloseAll")}</AlertDialogDescription>
          </AlertDialogHeader>
          {closeError && (
            <p role="alert" className="text-foreground flex items-start gap-1.5 text-sm">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0 break-words">{closeError}</span>
            </p>
          )}
          <AlertDialogFooter>
            <Button
              type="button"
              variant="outline"
              autoFocus
              disabled={busy}
              onClick={() => {
                setConfirmCloseAll(false);
                setCloseError(null);
              }}
            >
              {t("clash.prompts.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={() => void closeAll()}
            >
              {busy && <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />}
              {t("clash.conn.closeAll")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function ConnectionRow({
  connection,
  onClose,
}: {
  connection: ClashConnection;
  onClose: () => void;
}) {
  const { t } = useAppTranslation();
  const [expanded, setExpanded] = useState(false);
  const host = connection.host || connection.destination || connection.rulePayload || connection.id;
  const label = connection.host || connection.destination || connection.rulePayload || "—";
  const toggleLabel = expanded
    ? t("clash.conn.hideDetails", { name: host })
    : t("clash.conn.showDetails", { name: host });

  return (
    <div className="hover:bg-accent/40 flex items-start gap-2 border-b px-3 py-2 text-sm last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-1">
          <div
            className={cn(
              "min-w-0 flex-1 font-medium",
              expanded ? "break-all whitespace-pre-wrap" : "truncate"
            )}
            title={expanded ? undefined : label}
          >
            {label}
          </div>
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-expanded={expanded}
            aria-label={toggleLabel}
            title={toggleLabel}
            className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-foreground -mt-1 flex size-7 shrink-0 items-center justify-center rounded-md outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <ChevronDown
              aria-hidden="true"
              className={cn("size-3.5 transition-transform", expanded && "rotate-180")}
            />
          </button>
        </div>
        <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
          {connection.kind && <span>{connection.kind}</span>}
          {connection.network && <span>{connection.network}</span>}
          {connection.chains.length > 0 && (
            <span
              className={cn(
                "min-w-0 font-mono",
                expanded ? "break-all whitespace-pre-wrap" : "truncate"
              )}
            >
              {connection.chains.join(" → ")}
            </span>
          )}
          {connection.rule && (
            <span className="break-words">
              {connection.rule}
              {connection.rulePayload ? `(${connection.rulePayload})` : ""}
            </span>
          )}
          {connection.destination && (
            <span
              className={cn(
                "min-w-0 font-mono",
                expanded ? "break-all whitespace-pre-wrap" : "truncate"
              )}
            >
              {connection.destination}
            </span>
          )}
        </div>
        <div className="text-muted-foreground mt-1 flex items-center gap-3 font-mono text-xs tabular-nums @min-[40rem]:hidden">
          <span>↑ {formatBytes(connection.upload)}</span>
          <span>↓ {formatBytes(connection.download)}</span>
        </div>
      </div>
      <div className="hidden shrink-0 items-center gap-3 self-start pt-0.5 font-mono text-xs tabular-nums @min-[40rem]:flex">
        <span className="w-20 text-right">↑ {formatBytes(connection.upload)}</span>
        <span className="w-20 text-right">↓ {formatBytes(connection.download)}</span>
      </div>
      <IconButton
        title={t("clash.conn.closeNamed", { name: host })}
        onClick={onClose}
        className="shrink-0"
      >
        <X aria-hidden="true" className="size-3.5" />
      </IconButton>
    </div>
  );
}
