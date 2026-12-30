import { useState } from "react";
import { toast } from "sonner";
import { ProfileIcon } from "@/components/terminal/profile-icon";
import { SchemeSwatch } from "@/components/terminal/scheme-swatch";
import { useTerminalTheme } from "@/components/terminal/xterm-host";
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
import { useAppTranslation } from "@/hooks/use-app-translation";
import { terminalWindowsImport, type TerminalProfile, type TerminalSettings } from "@/commands";
import { adaptImportedProfiles } from "@/lib/terminal/profiles";
import { openTerminalProfileWindow } from "@/lib/terminal/profile-window";
import { schemeTheme } from "@/lib/terminal/schemes";
import { cn } from "@/lib/utils";

function newId(): string {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `p-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function TerminalProfiles({
  settings,
  getSettings,
  onCommit,
}: {
  settings: TerminalSettings | null;
  getSettings: () => TerminalSettings | null;
  onCommit: (next: TerminalSettings, debounced: boolean) => void;
}) {
  const { t } = useAppTranslation();
  const appTheme = useTerminalTheme();
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  /** Imported profiles waiting for the theme-background answer. */
  const [pendingImport, setPendingImport] = useState<TerminalProfile[] | null>(null);

  if (!settings) {
    return <div aria-hidden className="bg-muted h-24 animate-pulse rounded-md" />;
  }

  const profiles = settings.profiles;

  const addProfile = () => {
    const current = getSettings();
    if (!current) return;
    const id = newId();
    const profile: TerminalProfile = {
      id,
      name: t("settings.terminal.profileNewName"),
      commandLine: "",
      startingDirectory: "",
      icon: "",
      tabTitle: "",
      tabColor: "",
      hidden: false,
      colorScheme: "",
      fontFamily: null,
      fallbackFontFamily: null,
      fontSize: null,
      lineHeight: null,
      columnWidth: null,
      fontWeight: null,
      fontWeightBold: null,
    };
    onCommit({ ...current, profiles: [...current.profiles, profile] }, false);
    setConfirmDeleteId(null);
    void openTerminalProfileWindow(id);
  };

  const setDefaultProfile = (id: string) => {
    const current = getSettings();
    if (!current) return;
    onCommit({ ...current, defaultProfileId: id }, false);
  };

  const deleteProfile = (id: string) => {
    const current = getSettings();
    if (!current) return;
    onCommit(
      {
        ...current,
        profiles: current.profiles.filter((profile) => profile.id !== id),
        defaultProfileId: current.defaultProfileId === id ? "" : current.defaultProfileId,
      },
      false
    );
    setConfirmDeleteId(null);
  };

  const importProfiles = async () => {
    setImporting(true);
    try {
      const result = await terminalWindowsImport();
      if (result.profiles.length === 0) {
        toast.info(t("settings.terminal.profilesImportEmpty"));
        return;
      }
      const current = getSettings();
      if (!current) return;
      const taken = new Set(
        current.profiles.map((profile) => profile.name.trim().toLowerCase()).filter(Boolean)
      );
      const additions: TerminalProfile[] = [];
      for (const profile of result.profiles) {
        const key = profile.name.trim().toLowerCase();
        if (!key || taken.has(key)) continue;
        taken.add(key);
        additions.push({ ...profile, id: newId() });
      }
      if (additions.length === 0) {
        toast.success(t("settings.terminal.profilesImportSuccess", { count: 0 }));
        return;
      }
      setPendingImport(additions);
    } catch (error) {
      toast.error(t("settings.terminal.profilesImportFailed", { error: errorText(error) }));
    } finally {
      setImporting(false);
    }
  };

  const confirmImport = (followAppTheme: boolean) => {
    const additions = pendingImport;
    setPendingImport(null);
    if (!additions) return;
    const current = getSettings();
    if (!current) return;
    const adapted = adaptImportedProfiles(additions, followAppTheme);
    onCommit({ ...current, profiles: [...current.profiles, ...adapted] }, false);
    toast.success(t("settings.terminal.profilesImportSuccess", { count: adapted.length }));
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-base font-semibold">{t("settings.terminal.profilesTitle")}</h3>
          <p className="text-muted-foreground mt-0.5 text-sm">
            {t("settings.terminal.profilesDescription")}
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button variant="outline" size="sm" onClick={addProfile}>
            {t("settings.terminal.profileAdd")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={importing}
            onClick={() => void importProfiles()}
          >
            {t("settings.terminal.profilesImport")}
          </Button>
        </div>
      </div>

      {profiles.length === 0 ? (
        <p className="text-muted-foreground rounded-md border border-dashed px-3 py-4 text-sm">
          {t("settings.terminal.profilesEmpty")}
        </p>
      ) : (
        <div className="divide-y rounded-md border">
          {profiles.map((profile) => {
            const isDefault = profile.id === settings.defaultProfileId;
            const confirming = profile.id === confirmDeleteId;
            const theme =
              (profile.colorScheme ? schemeTheme(profile.colorScheme) : null) ?? appTheme;
            return (
              <div key={profile.id} className={cn("flex flex-wrap items-center gap-3 px-3 py-2.5")}>
                <div className="flex min-w-0 flex-1 basis-48 items-center gap-2.5">
                  <SchemeSwatch theme={theme} />
                  <div className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <ProfileIcon profile={profile} />
                      <span className="truncate text-sm font-medium">
                        {profile.name.trim() || t("settings.terminal.profileNewName")}
                      </span>
                      {isDefault ? (
                        <Badge variant="secondary">
                          {t("settings.terminal.profileDefaultBadge")}
                        </Badge>
                      ) : null}
                      {profile.hidden ? (
                        <Badge variant="outline">{t("settings.terminal.profileHiddenBadge")}</Badge>
                      ) : null}
                    </span>
                    <span className="text-muted-foreground mt-0.5 block truncate text-xs">
                      {profile.commandLine.trim() || t("localTerminal.defaultShell")}
                    </span>
                  </div>
                </div>

                {confirming ? (
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <span className="text-xs">
                      {t("settings.terminal.profileDeleteConfirm", { name: profile.name })}
                    </span>
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => deleteProfile(profile.id)}
                    >
                      {t("settings.terminal.profileDelete")}
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setConfirmDeleteId(null)}>
                      {t("settings.terminal.profileCancel")}
                    </Button>
                  </div>
                ) : (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void openTerminalProfileWindow(profile.id)}
                    >
                      {t("settings.terminal.profileEdit")}
                    </Button>
                    {!isDefault ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setDefaultProfile(profile.id)}
                      >
                        {t("settings.terminal.profileSetDefault")}
                      </Button>
                    ) : null}
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setConfirmDeleteId(profile.id)}
                    >
                      {t("settings.terminal.profileDelete")}
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <AlertDialog
        open={pendingImport !== null}
        onOpenChange={(open) => {
          if (!open) setPendingImport(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.terminal.profilesImportThemeTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.terminal.profilesImportThemeDescription", {
                count: pendingImport?.length ?? 0,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("settings.terminal.profileCancel")}</AlertDialogCancel>
            <Button variant="outline" onClick={() => confirmImport(false)}>
              {t("settings.terminal.profilesImportThemeKeep")}
            </Button>
            <AlertDialogAction onClick={() => confirmImport(true)}>
              {t("settings.terminal.profilesImportThemeFollow")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
