// The startup partition of the Settings window.
//
// Every control saves at once through `useAutostart`; the hook only replaces
// the local state after the backend accepted the change, so a rejected save
// leaves the old values on screen. Action failures are surfaced once here, as
// a toast translated from the error code, instead of by every child component.

import { useEffect, useState } from "react";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { autostartErrorKey } from "@/commands";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAutostart } from "@/hooks/use-autostart";
import { AutostartAppSwitches } from "@/components/autostart/autostart-app-switches";
import { AutostartLastRun } from "@/components/autostart/autostart-last-run";
import { AutostartMismatchBanner } from "@/components/autostart/autostart-mismatch-banner";
import { AutostartModuleRows } from "@/components/autostart/autostart-module-rows";

export function AutostartSection() {
  const { t } = useAppTranslation();
  const controller = useAutostart();
  const [restartOpen, setRestartOpen] = useState(false);

  const { actionError, config, status } = controller;

  // A dismissed UAC prompt is not a failure; everything else is.
  useEffect(() => {
    if (!actionError || actionError === "cancelled") return;
    toast.error(t(autostartErrorKey(actionError)));
  }, [actionError, t]);

  const header = (
    <div>
      <h2 className="text-lg font-semibold">{t("autostart.title")}</h2>
      <p className="text-muted-foreground mt-1 text-sm">{t("autostart.description")}</p>
    </div>
  );

  if (controller.loading) {
    return (
      <div role="status" className="space-y-6" aria-busy="true" aria-label={t("autostart.loading")}>
        {header}
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (controller.loadError || !config || !status) {
    return (
      <div className="space-y-4">
        {header}
        <div
          role="alert"
          className="border-border flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 text-sm"
        >
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 flex-1">{t("autostart.loadFailed")}</span>
          <Button type="button" variant="outline" size="sm" onClick={controller.reload}>
            <RefreshCw />
            {t("autostart.retry")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {header}

      <AutostartAppSwitches
        config={config}
        status={status}
        saving={controller.saving}
        onLaunchAtLogin={(value) => void controller.setLaunchAtLogin(value)}
        onRunAsAdmin={(value) => void controller.setRunAsAdmin(value)}
        onRestartRequest={() => setRestartOpen(true)}
      />

      <AutostartMismatchBanner
        status={status}
        saving={controller.saving}
        onRepair={() => void controller.repair()}
        onRestart={() => setRestartOpen(true)}
      />

      <AutostartModuleRows
        config={config}
        status={status}
        saving={controller.saving}
        onModuleChange={(module, value) => void controller.setModule(module, value)}
        onPluginChange={(id, value) => void controller.setPlugin(id, value)}
      />

      <AutostartLastRun
        lastRun={status.lastRun}
        status={status}
        testing={controller.testing}
        saving={controller.saving}
        onRunNow={() => void controller.runNow()}
        onRefresh={controller.reload}
      />

      <AlertDialog
        open={restartOpen}
        onOpenChange={(open) => {
          if (!open) setRestartOpen(false);
        }}
      >
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">
              {t("autostart.app.restartTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              {t("autostart.app.restartDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("autostart.app.restartCancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setRestartOpen(false);
                void controller.restartAsAdmin();
              }}
            >
              {t("autostart.app.restartConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
