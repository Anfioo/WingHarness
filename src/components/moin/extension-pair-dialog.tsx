import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import {
  MOIN_PAIR_REQUEST_EVENT,
  moinPairDecision,
  moinPendingPairs,
  type MoinPairRequest,
} from "@/commands";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";

/**
 * The app-wide prompt for extension auto-pairing.
 *
 * The backend emits `moin:pair-request` when the extension asks to connect and
 * waits for `moin_pair_decision`. Requests are queued FIFO and shown one at a
 * time; a one-shot `moin_pending_pairs` call catches up with requests that
 * arrived before this mounted. Dismissing the dialog counts as a denial.
 */
export function ExtensionPairDialog() {
  const { t } = useAppTranslation();
  const [queue, setQueue] = useState<MoinPairRequest[]>([]);
  const [deciding, setDeciding] = useState(false);
  const decidingRef = useRef(false);

  useEffect(() => {
    let active = true;
    const enqueue = (incoming: MoinPairRequest[]) => {
      setQueue((current) => {
        const ids = new Set(current.map((item) => item.id));
        const added = incoming.filter((item) => {
          if (!item?.id || ids.has(item.id)) return false;
          ids.add(item.id);
          return true;
        });
        return added.length ? [...current, ...added] : current;
      });
    };

    const unlisten = listen<MoinPairRequest>(MOIN_PAIR_REQUEST_EVENT, (event) => {
      if (active) enqueue([event.payload]);
    });
    void moinPendingPairs()
      .then((pending) => {
        if (active) enqueue(pending);
      })
      .catch(() => {
        // Catch-up is best-effort; windows without the command still get live events.
      });

    return () => {
      active = false;
      void unlisten.then((fn) => fn());
    };
  }, []);

  const current = queue[0];

  const decide = async (allow: boolean) => {
    if (!current || decidingRef.current) return;
    decidingRef.current = true;
    setDeciding(true);
    const id = current.id;
    try {
      await moinPairDecision(id, allow);
      toast.success(t(allow ? "moin.pair.allowed" : "moin.pair.denied"));
    } catch {
      toast.error(t("moin.pair.failed"));
    } finally {
      decidingRef.current = false;
      setDeciding(false);
      setQueue((pending) => pending.filter((item) => item.id !== id));
    }
  };

  const browserName = !current
    ? ""
    : current.browser === "chrome"
      ? t("moin.pair.browserChrome")
      : current.browser === "edge"
        ? t("moin.pair.browserEdge")
        : current.browser === "firefox"
          ? t("moin.pair.browserFirefox")
          : current.browser || t("moin.pair.browserOther");

  return (
    <AlertDialog
      open={current !== undefined}
      onOpenChange={(open) => {
        if (!open) void decide(false);
      }}
    >
      <AlertDialogContent>
        {current && (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("moin.pair.title")}</AlertDialogTitle>
              <AlertDialogDescription>{t("moin.pair.description")}</AlertDialogDescription>
            </AlertDialogHeader>

            <div className="space-y-3">
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2 text-sm">
                <dt className="text-muted-foreground">{t("moin.pair.origin")}</dt>
                <dd className="min-w-0">
                  <code className="font-mono text-xs break-all">{current.origin}</code>
                </dd>
                <dt className="text-muted-foreground">{t("moin.pair.browser")}</dt>
                <dd className="min-w-0 break-words">{browserName}</dd>
                <dt className="text-muted-foreground">{t("moin.pair.version")}</dt>
                <dd className="min-w-0 break-words">{current.version}</dd>
              </dl>

              <Badge
                variant={current.verified ? "secondary" : "outline"}
                className={
                  current.verified
                    ? "text-foreground"
                    : "max-w-full border-amber-500/60 text-left whitespace-normal text-amber-700 dark:text-amber-400"
                }
              >
                <span
                  aria-hidden
                  className={
                    current.verified
                      ? "size-1.5 shrink-0 rounded-full bg-emerald-500"
                      : "size-1.5 shrink-0 rounded-full bg-amber-500"
                  }
                />
                {current.verified ? t("moin.pair.verified") : t("moin.pair.unverified")}
              </Badge>
            </div>

            <AlertDialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={deciding}
                onClick={() => void decide(false)}
              >
                {t("moin.pair.deny")}
              </Button>
              <Button
                type="button"
                variant="default"
                disabled={deciding}
                aria-busy={deciding}
                onClick={() => void decide(true)}
              >
                {t("moin.pair.allow")}
              </Button>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
