// The banner that explains why the system startup registration disagrees with
// the saved intent, and offers the one action that can fix it.

import { LoaderCircle, TriangleAlert } from "lucide-react";
import type { AutostartStatus } from "@/commands";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";

type AutostartMismatchBannerProps = {
  status: AutostartStatus;
  saving: boolean;
  onRepair: () => void;
  /** Opens the section's restart confirmation. */
  onRestart: () => void;
};

/**
 * The first rule that matches wins, so the most specific explanation is shown.
 * A stale task comes first: the name exists but points elsewhere, which reads
 * as "missing" if the rules are checked in the other order.
 */
function mismatchKey(status: AutostartStatus): string | null {
  const { expected, runRegistered, runExists, taskRegistered, taskExists, pending } = status.system;

  if (taskExists && !taskRegistered) return "autostart.app.mismatchTaskStalePath";
  if (runExists && !runRegistered) return "autostart.app.mismatchRunStalePath";
  if (expected === "run" && !runRegistered) return "autostart.app.mismatchRunMissing";
  if (expected === "task" && !taskRegistered) return "autostart.app.mismatchTaskMissing";
  if (expected === "none" && (runRegistered || taskRegistered)) {
    return "autostart.app.mismatchNoneStale";
  }
  if (expected === "run" && taskRegistered) return "autostart.app.mismatchTaskStale";
  if (expected === "task" && runRegistered) return "autostart.app.mismatchRunStale";
  if (pending) return "autostart.app.registrationPending";
  return null;
}

/**
 * Adding or removing the Run entry needs no elevation, so a standard session
 * repairs those itself; only a task or a pending change asks for a restart.
 */
export function AutostartMismatchBanner({
  status,
  saving,
  onRepair,
  onRestart,
}: AutostartMismatchBannerProps) {
  const { t } = useAppTranslation();

  if (status.devBuild) return null;

  const key = mismatchKey(status);
  if (!key) return null;

  const { expected, taskExists, pending } = status.system;
  const needsAdmin =
    pending || taskExists || (expected === "task" && !status.system.taskRegistered);
  const restart = needsAdmin && !status.isAdmin;

  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-sm text-amber-700 dark:text-amber-300"
    >
      <TriangleAlert className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">
        {t(key)}
        {restart && (
          <span className="block text-xs opacity-80">{t("autostart.app.repairNeedsAdmin")}</span>
        )}
      </span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={saving}
        onClick={restart ? onRestart : onRepair}
      >
        {saving && <LoaderCircle className="animate-spin" />}
        {restart
          ? t(saving ? "autostart.app.restarting" : "autostart.app.restartNow")
          : t(saving ? "autostart.app.repairing" : "autostart.app.repair")}
      </Button>
    </div>
  );
}
