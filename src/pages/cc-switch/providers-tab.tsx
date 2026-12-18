import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { AlertCircle, Check, Loader2, Plus, RefreshCw, Settings, Upload } from "lucide-react";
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
import { Button, buttonVariants } from "@/components/ui/button";
import type { AppId, Provider } from "@/commands/services/ccs/types";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { openSettingsSection } from "@/lib/window";
import { cn } from "@/lib/utils";
import { APP_DISPLAY } from "./app-meta";
import { AppRail } from "./app-rail";
import { ProviderCard } from "./provider-card";
import { ProviderDialog } from "./provider-dialog";
import { ProviderImportDialog } from "./provider-import-dialog";

type ProviderAction = "switch" | "copy" | "delete";

interface BusyState {
  app: AppId;
  providerId: string;
  action: ProviderAction;
}

interface LoadError {
  app: AppId;
  message: string;
}

export function ProvidersTab() {
  const { t } = useAppTranslation();
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const [visibleApps, setVisibleApps] = useState<AppId[]>([]);
  const [currentApp, setCurrentApp] = useState<AppId | null>(null);
  const [appsLoading, setAppsLoading] = useState(true);
  const [appsError, setAppsError] = useState<string | null>(null);
  const [appsAttempt, setAppsAttempt] = useState(0);

  const [providers, setProviders] = useState<Provider[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [loadedApp, setLoadedApp] = useState<AppId | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<LoadError | null>(null);
  const [busy, setBusy] = useState<BusyState | null>(null);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Provider | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<{ app: AppId; provider: Provider } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const requestRef = useRef(0);
  const activeAppRef = useRef<AppId | null>(null);
  const busyRef = useRef(false);
  const busyTokenRef = useRef(0);
  const deletingRef = useRef(false);
  const triggerRef = useRef<HTMLElement | null>(null);
  const pendingFocusRef = useRef<{ app: AppId; target: string | null } | null>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const providerDialogTriggerRef = useRef<HTMLElement | null>(null);
  const importDialogTriggerRef = useRef<HTMLElement | null>(null);

  // Load the visible apps once, and again when the user retries after failure.
  useEffect(() => {
    let cancelled = false;
    setAppsLoading(true);
    setAppsError(null);
    void (async () => {
      try {
        const visible = await ccsGetVisibleApps();
        if (cancelled) return;
        const apps = visible.filter((id): id is AppId => id in APP_DISPLAY);
        setVisibleApps(apps);
        setCurrentApp((previous) =>
          previous && apps.includes(previous) ? previous : apps.length > 0 ? apps[0] : null
        );
        setAppsLoading(false);
      } catch (error) {
        if (cancelled) return;
        setVisibleApps([]);
        setCurrentApp(null);
        setAppsError(String(error));
        setAppsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [appsAttempt]);

  const runLoad = useCallback(async (app: AppId, options: { sync: boolean }) => {
    const requestId = ++requestRef.current;
    if (activeAppRef.current !== app) return;
    setLoading(true);
    setLoadError(null);
    setLoadedApp(null);
    setProviders([]);
    setCurrentId(null);
    if (options.sync) {
      try {
        const applied = await ccsSyncFromCcSwitch(app);
        if (requestId !== requestRef.current || activeAppRef.current !== app) return;
        if (applied) {
          toast.success(
            tRef.current("cc-switch.provider.syncedFromCcSwitch", {
              name: applied,
              defaultValue: `Switched to ${applied} from CC Switch`,
            })
          );
        }
      } catch (error) {
        if (requestId !== requestRef.current || activeAppRef.current !== app) return;
        toast.error(String(error));
      }
    }
    try {
      const [list, current] = await Promise.all([ccsGetProviders(app), ccsGetCurrentProvider(app)]);
      if (requestId !== requestRef.current || activeAppRef.current !== app) return;
      setProviders(list);
      setCurrentId(current);
      setLoadedApp(app);
      setLoading(false);
    } catch (error) {
      if (requestId !== requestRef.current || activeAppRef.current !== app) return;
      setProviders([]);
      setCurrentId(null);
      setLoadedApp(app);
      setLoadError({ app, message: String(error) });
      setLoading(false);
    }
  }, []);

  // Entering an app first aligns with the official CC Switch selection; a
  // passive refresh never runs that sync.
  useEffect(() => {
    activeAppRef.current = currentApp;
    requestRef.current += 1;
    busyTokenRef.current += 1;
    busyRef.current = false;
    setBusy(null);
    if (!currentApp) {
      setLoading(false);
      setLoadedApp(null);
      setProviders([]);
      setCurrentId(null);
      setLoadError(null);
      return;
    }
    setLoading(true);
    setLoadError(null);
    setLoadedApp(null);
    setProviders([]);
    setCurrentId(null);
    void runLoad(currentApp, { sync: true });
  }, [currentApp, runLoad]);

  // A settings import only refreshes the list. Never run selection sync on this event.
  const onImported = useEffectEvent(() => {
    const app = activeAppRef.current;
    if (app) void runLoad(app, { sync: false });
  });

  useEffect(() => {
    const unlisten = listen("ccs:providers-imported", () => onImported(), { target: "main" });
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, []);

  const beginBusy = (next: BusyState): number | null => {
    if (busyRef.current) return null;
    const token = ++busyTokenRef.current;
    busyRef.current = true;
    setBusy(next);
    return token;
  };

  const endBusy = (token: number) => {
    if (busyTokenRef.current !== token) return;
    busyRef.current = false;
    setBusy(null);
  };

  const handleSwitch = async (provider: Provider) => {
    const app = currentApp;
    if (!app || loadedApp !== app || provider.id === currentId) return;
    const token = beginBusy({ app, providerId: provider.id, action: "switch" });
    if (token === null) return;
    try {
      await ccsSwitchProvider(app, provider.id);
      if (activeAppRef.current !== app) return;
      setCurrentId(provider.id);
      toast.success(
        t("cc-switch.provider.switched", {
          name: provider.name,
          defaultValue: `Switched to ${provider.name}`,
        })
      );
    } catch (error) {
      if (activeAppRef.current === app) toast.error(String(error));
    } finally {
      endBusy(token);
    }
  };

  const handleCopy = async (provider: Provider) => {
    const app = currentApp;
    if (!app || loadedApp !== app) return;
    const token = beginBusy({ app, providerId: provider.id, action: "copy" });
    if (token === null) return;
    try {
      await ccsDuplicateProvider(app, provider.id);
      if (activeAppRef.current !== app) return;
      await runLoad(app, { sync: false });
      if (activeAppRef.current === app) {
        toast.success(t("cc-switch.provider.duplicated", "Provider duplicated"));
      }
    } catch (error) {
      if (activeAppRef.current === app) toast.error(String(error));
    } finally {
      endBusy(token);
    }
  };

  const openDelete = (provider: Provider) => {
    if (!currentApp || busyRef.current) return;
    triggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDeleteError(null);
    setDeleteTarget({ app: currentApp, provider });
  };

  const resetDeleteDialog = () => {
    if (deletingRef.current) return;
    setDeleteTarget(null);
    setDeleteError(null);
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deletingRef.current) return;
    const { app, provider } = deleteTarget;
    deletingRef.current = true;
    setDeleting(true);
    setDeleteError(null);
    try {
      await ccsDeleteProvider(app, provider.id);
      if (activeAppRef.current === app) {
        const index = providers.findIndex((item) => item.id === provider.id);
        const neighbor = providers[index + 1] ?? providers[index - 1] ?? null;
        pendingFocusRef.current = { app, target: neighbor?.id ?? null };
        await runLoad(app, { sync: false });
        if (activeAppRef.current === app) {
          toast.success(
            t(
              "cc-switch.provider.deletedResidue",
              "Provider deleted. Clean up any remaining config entries manually."
            )
          );
        }
      }
      setDeleteTarget(null);
      setDeleteError(null);
    } catch (error) {
      if (activeAppRef.current === app) {
        setDeleteError(String(error));
      } else {
        setDeleteTarget(null);
      }
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  };

  // Return focus to the card button that opened the delete confirmation.
  useEffect(() => {
    if (deleteTarget !== null) return;
    const trigger = triggerRef.current;
    triggerRef.current = null;
    if (!trigger) return;
    requestAnimationFrame(() => {
      if (trigger.isConnected) trigger.focus();
    });
  }, [deleteTarget]);

  // After a confirmed delete, move focus to the adjacent card or the add button.
  useEffect(() => {
    if (deleteTarget !== null) return;
    const pending = pendingFocusRef.current;
    if (!pending || pending.app !== currentApp || loading || loadedApp !== currentApp) return;
    pendingFocusRef.current = null;
    requestAnimationFrame(() => {
      if (pending.target) {
        const card = Array.from(
          document.querySelectorAll<HTMLElement>("[data-ccs-provider-id]")
        ).find((element) => element.dataset.ccsProviderId === pending.target);
        const button = card?.querySelector<HTMLElement>("button:not([disabled])");
        if (button) {
          button.focus();
          return;
        }
      }
      addButtonRef.current?.focus();
    });
  }, [deleteTarget, providers, currentApp, loading, loadedApp]);

  const openAdd = (trigger?: HTMLElement | null) => {
    providerDialogTriggerRef.current =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setEditing(null);
    setDialogOpen(true);
  };

  const openEdit = (provider: Provider) => {
    providerDialogTriggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditing(provider);
    setDialogOpen(true);
  };

  // A controlled dialog has no Radix trigger to restore focus to; put it back
  // on the control that opened it (or the add button if that card is gone).
  useEffect(() => {
    if (dialogOpen) return;
    const trigger = providerDialogTriggerRef.current;
    providerDialogTriggerRef.current = null;
    if (!trigger) return;
    requestAnimationFrame(() => {
      if (trigger.isConnected) trigger.focus();
      else addButtonRef.current?.focus();
    });
  }, [dialogOpen]);

  useEffect(() => {
    if (importOpen) return;
    const trigger = importDialogTriggerRef.current;
    importDialogTriggerRef.current = null;
    if (!trigger) return;
    requestAnimationFrame(() => {
      if (trigger.isConnected) trigger.focus();
      else addButtonRef.current?.focus();
    });
  }, [importOpen]);

  const refreshCurrent = () => {
    if (!currentApp || loading || busy !== null) return;
    void runLoad(currentApp, { sync: false });
  };

  const headerTitle = currentApp ? APP_DISPLAY[currentApp].name : t("cc-switch.provider.title");
  const headerDescription = currentApp
    ? t(`cc-switch.app.${currentApp}.description`)
    : t("cc-switch.provider.subtitle");

  const activeBusy = busy && busy.app === currentApp ? busy : null;
  const actionsLocked = busy !== null;
  const currentAppLabel = currentApp ? APP_DISPLAY[currentApp].name : "";

  if (appsLoading) {
    return (
      <div
        role="status"
        className="text-muted-foreground flex items-center justify-center gap-2 py-10 text-sm"
      >
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        {t("cc-switch.provider.loading")}
      </div>
    );
  }

  if (appsError) {
    return (
      <div
        role="alert"
        className="border-border rounded-xl border border-dashed px-4 py-10 text-center"
      >
        <p className="text-foreground flex flex-wrap items-center justify-center gap-2 text-sm">
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">
            {t("cc-switch.provider.appsLoadFailed")} {appsError}
          </span>
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={() => setAppsAttempt((attempt) => attempt + 1)}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
          {t("cc-switch.provider.retry")}
        </Button>
      </div>
    );
  }

  if (visibleApps.length === 0) {
    return (
      <div className="border-border rounded-xl border border-dashed px-4 py-12 text-center">
        <p className="text-muted-foreground text-sm">
          {t(
            "cc-switch.provider.noVisibleApps",
            "No visible apps. Enable at least one in Settings."
          )}
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={() => void openSettingsSection("ccs")}
        >
          <Settings className="size-4" aria-hidden="true" />
          {t("cc-switch.provider.noVisibleAppsAction")}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 gap-3 @2xl:gap-6">
      <AppRail
        apps={visibleApps}
        current={currentApp}
        onSelect={setCurrentApp}
        disabled={actionsLocked}
      />

      <div key={currentApp} className="min-w-0 flex-1 space-y-4 overflow-y-auto p-1">
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1 basis-48">
            <h2 className="text-lg font-semibold">{headerTitle}</h2>
            <p className="text-muted-foreground text-sm break-words">{headerDescription}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="icon-sm"
              title={t("cc-switch.provider.refresh", "Refresh")}
              aria-label={t("cc-switch.provider.refresh", "Refresh")}
              onClick={refreshCurrent}
              disabled={!currentApp || loading || actionsLocked}
            >
              <RefreshCw className={cn("size-4", loading && "animate-spin")} aria-hidden="true" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={(event) => {
                importDialogTriggerRef.current = event.currentTarget;
                setImportOpen(true);
              }}
              disabled={!currentApp || loading || actionsLocked}
            >
              <Upload data-icon="inline-start" className="@max-[33rem]:hidden" aria-hidden="true" />
              {t("cc-switch.import.title")}
            </Button>
            <Button
              ref={addButtonRef}
              size="sm"
              onClick={(event) => openAdd(event.currentTarget)}
              disabled={!currentApp || loading || actionsLocked}
            >
              <Plus data-icon="inline-start" className="@max-[33rem]:hidden" aria-hidden="true" />
              {t("cc-switch.provider.add")}
            </Button>
          </div>
        </div>

        {!currentApp ? null : loading || loadedApp !== currentApp ? (
          <div
            role="status"
            className="text-muted-foreground flex items-center justify-center gap-2 py-10 text-center text-sm"
          >
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            {t("cc-switch.provider.loading")}
          </div>
        ) : loadError && loadError.app === currentApp ? (
          <div
            role="alert"
            className="border-border rounded-xl border border-dashed px-4 py-10 text-center"
          >
            <p className="text-foreground flex flex-wrap items-center justify-center gap-2 text-sm">
              <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">
                {t("cc-switch.provider.loadFailed", {
                  app: currentAppLabel,
                  defaultValue: `Could not load providers for ${currentAppLabel}.`,
                })}{" "}
                {loadError.message}
              </span>
            </p>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => currentApp && void runLoad(currentApp, { sync: false })}
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              {t("cc-switch.provider.retry")}
            </Button>
          </div>
        ) : providers.length === 0 ? (
          <div className="border-border rounded-xl border border-dashed py-12 text-center">
            <p className="text-muted-foreground text-sm">{t("cc-switch.provider.empty")}</p>
          </div>
        ) : (
          // Fluid columns: the grid adds as many cards as the width allows.
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-3">
            {providers.map((provider) => (
              <ProviderCard
                key={provider.id}
                provider={provider}
                active={provider.id === currentId}
                busy={activeBusy?.providerId === provider.id}
                busyAction={activeBusy?.providerId === provider.id ? activeBusy.action : null}
                locked={actionsLocked}
                onSwitch={handleSwitch}
                onEdit={openEdit}
                onCopy={handleCopy}
                onDelete={openDelete}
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
          onSaved={() => currentApp && void runLoad(currentApp, { sync: false })}
        />
      )}

      {currentApp && importOpen && (
        <ProviderImportDialog
          app={currentApp}
          open={importOpen}
          onOpenChange={setImportOpen}
          onImported={() => currentApp && void runLoad(currentApp, { sync: false })}
        />
      )}

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(next) => {
          if (!next) resetDeleteDialog();
        }}
      >
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("cc-switch.provider.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription className="space-y-2">
              <span className="block">
                {t("cc-switch.provider.deleteContext", {
                  app: deleteTarget ? APP_DISPLAY[deleteTarget.app].name : "",
                  defaultValue: "This removes the provider from the app.",
                })}
              </span>
              {deleteTarget && (
                <>
                  <span className="text-foreground block font-medium break-all">
                    {deleteTarget.provider.name}
                  </span>
                  <span className="text-muted-foreground block font-mono text-xs break-all">
                    ID: {deleteTarget.provider.id}
                  </span>
                  {deleteTarget.provider.id === currentId && (
                    <span className="flex">
                      <Badge className="gap-1" variant="secondary">
                        <Check className="size-3" aria-hidden="true" />
                        {t("cc-switch.provider.current")}
                      </Badge>
                    </span>
                  )}
                  <span className="block">{t("cc-switch.provider.deleteResidueBefore")}</span>
                  {deleteError && (
                    <span role="alert" className="text-foreground flex items-start gap-1.5 text-xs">
                      <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                      <span className="min-w-0 break-words">
                        {t("cc-switch.provider.deleteFailed", {
                          name: deleteTarget.provider.name,
                          defaultValue: `Could not delete ${deleteTarget.provider.name}.`,
                        })}{" "}
                        {deleteError}
                      </span>
                    </span>
                  )}
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              autoFocus
              disabled={deleting}
              onClick={(event) => {
                event.preventDefault();
                resetDeleteDialog();
              }}
            >
              {t("cc-switch.provider.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              disabled={deleting}
              onClick={(event) => {
                event.preventDefault();
                void confirmDelete();
              }}
            >
              {deleting && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
              {deleting ? t("cc-switch.provider.deleting") : t("cc-switch.provider.deleteAction")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
