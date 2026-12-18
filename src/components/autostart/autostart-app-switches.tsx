// The application-level startup switches: start when signing in, run elevated,
// and the identity of the current session with its restart guidance.

import { useState } from "react";
import { LoaderCircle, ShieldCheck, User } from "lucide-react";
import type { AutostartConfig, AutostartStatus } from "@/commands";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { AutostartField, AutostartGroup } from "./autostart-layout";

type AutostartAppSwitchesProps = {
  config: AutostartConfig;
  status: AutostartStatus;
  saving: boolean;
  onLaunchAtLogin: (value: boolean) => void;
  onRunAsAdmin: (value: boolean) => void;
  /** Opens the section's restart confirmation. */
  onRestartRequest: () => void;
};

/**
 * Elevation is asked for before it is saved: enabling it means every child
 * process and embedded page inherits administrator rights. Turning it off never
 * asks, because the next standard start is the safe direction.
 */
export function AutostartAppSwitches({
  config,
  status,
  saving,
  onLaunchAtLogin,
  onRunAsAdmin,
  onRestartRequest,
}: AutostartAppSwitchesProps) {
  const { t } = useAppTranslation();
  const [confirmingAdmin, setConfirmingAdmin] = useState(false);

  const devBuild = status.devBuild;
  const disabled = saving || devBuild;

  const changeAdmin = (value: boolean) => {
    if (!value) {
      onRunAsAdmin(false);
      return;
    }
    setConfirmingAdmin(true);
  };

  return (
    <AutostartGroup title={t("autostart.app.title")} description={t("autostart.app.description")}>
      <div className="space-y-4">
        <AutostartField
          label={t("autostart.app.launchAtLogin")}
          hint={t("autostart.app.launchAtLoginHint")}
          control={
            <Switch
              checked={config.launchAtLogin}
              disabled={disabled}
              aria-label={t("autostart.app.launchAtLogin")}
              onCheckedChange={onLaunchAtLogin}
            />
          }
        />
        <AutostartField
          label={t("autostart.app.runAsAdmin")}
          hint={t("autostart.app.runAsAdminHint")}
          control={
            <Switch
              checked={config.runAsAdmin}
              disabled={disabled}
              aria-label={t("autostart.app.runAsAdmin")}
              onCheckedChange={changeAdmin}
            />
          }
        />
      </div>

      {devBuild && (
        <p className="text-muted-foreground rounded-md border border-dashed px-3 py-2 text-xs">
          {t("autostart.devBuildHint")}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={status.isAdmin ? "default" : "secondary"} className="gap-1">
          {status.isAdmin ? <ShieldCheck /> : <User />}
          {t(status.isAdmin ? "autostart.app.adminBadge" : "autostart.app.standardBadge")}
        </Badge>
        {status.isAdmin && !config.runAsAdmin && (
          <span className="text-muted-foreground text-xs">
            {t("autostart.app.adminPendingHint")}
          </span>
        )}
        {!status.isAdmin && config.runAsAdmin && (
          <span className="text-muted-foreground text-xs">
            {t("autostart.app.standardPendingHint")}
          </span>
        )}
      </div>

      {!status.isAdmin && config.runAsAdmin && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={saving}
          onClick={onRestartRequest}
        >
          {saving ? <LoaderCircle className="animate-spin" /> : <ShieldCheck />}
          {t(saving ? "autostart.app.restarting" : "autostart.app.restartNow")}
        </Button>
      )}

      <AlertDialog
        open={confirmingAdmin}
        onOpenChange={(open) => {
          if (!open) setConfirmingAdmin(false);
        }}
      >
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">
              {t("autostart.app.enableAdminTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              {t("autostart.app.enableAdminDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("autostart.app.enableAdminCancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmingAdmin(false);
                onRunAsAdmin(true);
              }}
            >
              {t("autostart.app.enableAdminConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AutostartGroup>
  );
}
