import { useCallback, useEffect, useRef, useState } from "react";
import { Eraser, Loader2, MemoryStick } from "lucide-react";
import { toast } from "sonner";
import { memoryStatus, memoryTrim } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";

/** How often the title bar refreshes the figure while the window is visible. */
const POLL_MS = 5000;

/** A byte count as the pill shows it: `836 MB`, `1.78 GB`. */
function formatMemory(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${Math.round(mb)} MB`;
}

/**
 * The main window's memory pill: what the app and its child processes use, and
 * a button that empties their working sets. Only the process tree of this app
 * is touched — the rest of the machine is left alone.
 */
export function MemoryMeter() {
  const { t } = useAppTranslation();
  const [used, setUsed] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  const read = useCallback(async () => {
    if (document.hidden) return;
    try {
      const status = await memoryStatus();
      if (alive.current) setUsed(status.usedBytes);
    } catch {
      // An unreadable process tree leaves the pill blank instead of guessing.
      if (alive.current) setUsed(null);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void read();
    const timer = window.setInterval(() => void read(), POLL_MS);
    const onVisibility = () => void read();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [read]);

  const clean = useCallback(async () => {
    setBusy(true);
    try {
      const result = await memoryTrim();
      setUsed(result.afterBytes);
      const freed = Math.max(0, result.beforeBytes - result.afterBytes);
      toast.success(
        freed > 0 ? t("memory.freed", { size: formatMemory(freed) }) : t("memory.nothingToFree")
      );
    } catch (error) {
      toast.error(t("memory.failed"), { description: String(error) });
    } finally {
      setBusy(false);
    }
  }, [t]);

  return (
    <div className="flex items-center gap-1">
      <MemoryStick className="size-3.5 shrink-0 text-slate-400" aria-hidden="true" />
      <span
        className="w-16 text-xs text-slate-400 tabular-nums"
        title={t("memory.hint")}
        aria-label={t("memory.hint")}
      >
        {used === null ? "--" : formatMemory(used)}
      </span>
      <button
        onClick={() => void clean()}
        disabled={busy || used === null}
        className="hover:bg-accent hover:text-accent-foreground flex size-6 cursor-pointer items-center justify-center rounded-md text-slate-400 transition-colors disabled:cursor-default disabled:opacity-50"
        title={t("memory.clean")}
        aria-label={t("memory.clean")}
        tabIndex={-1}
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Eraser className="size-3.5" />}
      </button>
    </div>
  );
}
