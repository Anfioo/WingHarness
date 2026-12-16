import { useCallback, useEffect, useEffectEvent, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Plus, RefreshCw, Upload } from "lucide-react";
import { toast } from "sonner";
import {
  ccsDeleteProvider,
  ccsDuplicateProvider,
  ccsGetCurrentProvider,
  ccsGetProviders,
  ccsGetVisibleApps,
  ccsSwitchProvider,
  ccsSyncFromCcSwitch,
} from "@/commands";
import { Button } from "@/components/ui/button";
import type { AppId, Provider } from "@/commands/services/ccs/types";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { APP_DISPLAY } from "./app-meta";
import { AppRail } from "./app-rail";
import { ProviderCard } from "./provider-card";
import { ProviderDialog } from "./provider-dialog";
import { ProviderImportDialog } from "./provider-import-dialog";

export function ProvidersTab() {
  const { t } = useAppTranslation();
  const [visibleApps, setVisibleApps] = useState<AppId[]>([]);
  const [currentApp, setCurrentApp] = useState<AppId | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Provider | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  // On first mount: load the visible apps and select the first one.
  useEffect(() => {
    void (async () => {
      try {
        const visible = await ccsGetVisibleApps();
        const apps = visible.filter((id): id is AppId => id in APP_DISPLAY);
        setVisibleApps(apps);
        if (apps.length > 0) setCurrentApp(apps[0]);
        else setLoading(false);
      } catch (error) {
        toast.error(String(error));
        setLoading(false);
      }
    })();
  }, []);

  const loadProviders = useCallback(async (app: AppId) => {
    setLoading(true);
    try {
      const [list, current] = await Promise.all([ccsGetProviders(app), ccsGetCurrentProvider(app)]);
      setProviders(list);
      setCurrentId(current);
    } catch (error) {
      toast.error(String(error));
    } finally {
      setLoading(false);
    }
  }, []);

  // A settings import only refreshes the list. Never run selection sync on this event.
  const onImported = useEffectEvent(() => {
    if (currentApp) void loadProviders(currentApp);
  });

  useEffect(() => {
    const unlisten = listen("ccs:providers-imported", () => onImported(), { target: "main" });
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, []);

  useEffect(() => {
    if (!currentApp) return;
    // Hide the previous app's cards immediately; the sync call may take a moment.
    setLoading(true);
    void (async () => {
      // Entering the page (or switching apps) first aligns with the official CC
      // Switch selection; the backend returns null when the switch is off.
      try {
        const applied = await ccsSyncFromCcSwitch(currentApp);
        if (applied) {
          toast.success(
            t("cc-switch.provider.syncedFromCcSwitch", {
              name: applied,
              defaultValue: `Switched to ${applied} from CC Switch`,
            })
          );
        }
      } catch (error) {
        toast.error(String(error));
      }
      await loadProviders(currentApp);
    })();
  }, [currentApp, loadProviders, t]);

  const handleSwitch = async (provider: Provider) => {
    if (!currentApp || provider.id === currentId) return;
    setBusyId(provider.id);
    try {
      await ccsSwitchProvider(currentApp, provider.id);
      setCurrentId(provider.id);
      toast.success(
        t("cc-switch.provider.switched", {
          name: provider.name,
          defaultValue: `Switched to ${provider.name}`,
        })
      );
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleCopy = async (provider: Provider) => {
    if (!currentApp) return;
    setBusyId(provider.id);
    try {
      await ccsDuplicateProvider(currentApp, provider.id);
      await loadProviders(currentApp);
      toast.success(t("cc-switch.provider.duplicated", "Provider duplicated"));
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (provider: Provider) => {
    if (!currentApp) return;
    if (!window.confirm(t("cc-switch.provider.deleteConfirm"))) return;
    setBusyId(provider.id);
    try {
      await ccsDeleteProvider(currentApp, provider.id);
      await loadProviders(currentApp);
      // The delete command only returns a boolean, so whether the live config
      // still references the provider cannot be reported yet.
      toast.success(
        t(
          "cc-switch.provider.deletedResidue",
          "Provider deleted. Clean up any remaining config entries manually."
        )
      );
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusyId(null);
    }
  };

  const openAdd = () => {
    setEditing(null);
    setDialogOpen(true);
  };

  const openEdit = (provider: Provider) => {
    setEditing(provider);
    setDialogOpen(true);
  };

  const headerTitle = currentApp ? APP_DISPLAY[currentApp].name : t("cc-switch.provider.title");
  const headerDescription = currentApp
    ? t(`cc-switch.app.${currentApp}.description`)
    : t("cc-switch.provider.subtitle");

  return (
    <div className="flex w-full flex-col gap-4 md:flex-row md:items-start md:gap-6">
      <AppRail apps={visibleApps} current={currentApp} onSelect={setCurrentApp} />

      <div className="min-w-0 flex-1 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold">{headerTitle}</h2>
            <p className="text-muted-foreground text-sm">{headerDescription}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              title={t("cc-switch.provider.refresh", "Refresh")}
              aria-label={t("cc-switch.provider.refresh", "Refresh")}
              onClick={() => currentApp && loadProviders(currentApp)}
              disabled={!currentApp || loading}
            >
              <RefreshCw className={cn("size-4", loading && "animate-spin")} />
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setImportOpen(true)}
              disabled={!currentApp}
            >
              <Upload className="size-4" />
              {t("cc-switch.import.title")}
            </Button>
            <Button size="sm" onClick={openAdd} disabled={!currentApp}>
              <Plus className="size-4" />
              {t("cc-switch.provider.add")}
            </Button>
          </div>
        </div>

        {!currentApp ? (
          <div className="border-card rounded-xl border border-dashed py-12 text-center">
            <p className="text-muted-foreground text-sm">
              {t(
                "cc-switch.provider.noVisibleApps",
                "No visible apps. Enable at least one in Settings."
              )}
            </p>
          </div>
        ) : loading ? (
          <div className="text-muted-foreground py-10 text-center text-sm">
            {t("cc-switch.provider.loading")}
          </div>
        ) : providers.length === 0 ? (
          <div className="border-card rounded-xl border border-dashed py-12 text-center">
            <p className="text-muted-foreground text-sm">{t("cc-switch.provider.empty")}</p>
            <div className="mt-3 flex items-center justify-center gap-2">
              <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
                <Upload className="size-4" />
                {t("cc-switch.import.title")}
              </Button>
              <Button size="sm" onClick={openAdd}>
                <Plus className="size-4" />
                {t("cc-switch.provider.add")}
              </Button>
            </div>
          </div>
        ) : (
          // Fluid columns: the grid adds as many cards as the width allows.
          <div className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3">
            {providers.map((provider) => (
              <ProviderCard
                key={provider.id}
                provider={provider}
                active={provider.id === currentId}
                busy={busyId === provider.id}
                onSwitch={handleSwitch}
                onEdit={openEdit}
                onCopy={handleCopy}
                onDelete={handleDelete}
              />
            ))}
          </div>
        )}
      </div>

      {currentApp && dialogOpen && (
        <ProviderDialog
          key={`${currentApp}-${editing?.id ?? "new"}`}
          app={currentApp}
          editing={editing}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          onSaved={() => loadProviders(currentApp)}
        />
      )}

      {currentApp && importOpen && (
        <ProviderImportDialog
          app={currentApp}
          open={importOpen}
          onOpenChange={setImportOpen}
          onImported={() => loadProviders(currentApp)}
        />
      )}
    </div>
  );
}
