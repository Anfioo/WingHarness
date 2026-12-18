import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { AlertTriangle } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { ScoopBucketsPanel } from "@/components/scoop/buckets-panel";
import { ScoopDetailSheet } from "@/components/scoop/detail-sheet";
import { ScoopDiagnosticsPanel } from "@/components/scoop/diagnostics-panel";
import { ScoopInstallPanel } from "@/components/scoop/install-panel";
import { ScoopOverviewPanel } from "@/components/scoop/overview-panel";
import { ScoopRunDock } from "@/components/scoop/run-dock";
import { ScoopSearchPanel } from "@/components/scoop/search-panel";
import { ScoopSettingsPanel } from "@/components/scoop/settings-panel";
import { ScoopTrayPanel } from "@/components/scoop/tray-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useScoopPage } from "@/hooks/use-scoop-page";
import { useRouter } from "@/lib/router";
import { isScoopTab, SCOOP_TAB_EVENT, scoopTabFromSearch, type ScoopTab } from "@/lib/scoop-tabs";

/**
 * The page's own shape, drawn while the status is read: the tab row, then the
 * three counters, the folded paths line and the apps card of the overview.
 */
function ScoopLoadingScreen() {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex shrink-0 items-center gap-1">
        {[0, 1, 2, 3, 4, 5].map((tab) => (
          <Skeleton key={tab} className="h-8 min-w-0 flex-1 rounded-md sm:w-24 sm:flex-none" />
        ))}
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-hidden">
        <div className="grid gap-3 sm:grid-cols-3">
          {[0, 1, 2].map((card) => (
            <div key={card} className="border-border space-y-2 rounded-xl border p-4">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-5 w-24" />
            </div>
          ))}
        </div>

        <div className="border-border flex items-center justify-between gap-2 rounded-xl border px-4 py-2">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-6 w-16" />
        </div>

        <div className="border-border space-y-3 rounded-xl border p-4">
          <Skeleton className="h-4 w-32" />
          {[0, 1, 2].map((row) => (
            <Skeleton key={row} className="h-9 w-full rounded-md" />
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Scoop, in two states: the install screen until there is an install on disk,
 * then the version/overview with search, buckets and settings tabs.
 */
export default function ScoopPage() {
  const { t } = useAppTranslation();
  const { search } = useRouter();
  const page = useScoopPage();
  // The install folder says "installed" long before the catalog is read, so the
  // badge and the loading screen never claim "not installed" about an install
  // that is there. `status` overrules it as soon as it arrives; until either
  // probe answers, the header stays neutral instead of guessing "missing".
  const installed = page.status
    ? page.status.installed
    : page.quickInstalled === true
      ? true
      : null;
  const badgeVariant =
    installed === true ? "default" : installed === false ? "secondary" : "outline";
  const badgeLabel =
    installed === true
      ? t("scoop.status.installed")
      : installed === false
        ? t("scoop.status.missing")
        : page.loading
          ? t("scoop.status.checking")
          : t("scoop.status.unknown");
  // `install` is not a tab in the list: it is the pre-install screen that
  // replaces the whole `Tabs` while there is nothing on disk.
  const [tab, setTab] = useState<ScoopTab | "install">(
    () => scoopTabFromSearch(search) ?? "overview"
  );

  // The tray popup's "Edit tray menu" row lands on `?tab=tray`; read that on
  // mount and whenever another window navigates the page somewhere else.
  useEffect(() => {
    const next = scoopTabFromSearch(search);
    if (next) setTab(next);
  }, [search]);

  // The same row also emits this event, because navigating to a URL that is
  // already current is a no-op: without it, coming back to the tab after
  // clicking another one would leave the clicked tab showing.
  useEffect(() => {
    const unlisten = listen<ScoopTab>(SCOOP_TAB_EVENT, (event) => {
      if (isScoopTab(event.payload)) setTab(event.payload);
    });
    return () => {
      void unlisten.then((off) => off());
    };
  }, []);

  // The install tab only exists while there is nothing installed; the tab list
  // and this effect keep the selected value legal when that state flips.
  useEffect(() => {
    if (!page.status) return;
    if (page.status.installed && tab === "install") setTab("overview");
    if (!page.status.installed && tab !== "install") setTab("install");
  }, [page.status, tab]);

  return (
    <AppShell>
      <div className="short:gap-2 @container flex h-full min-h-0 w-full min-w-0 flex-col gap-3">
        <header className="short:items-center flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h1 className="text-xl font-semibold">{t("scoop.title")}</h1>
            <p className="text-muted-foreground short:sr-only text-sm">{t("scoop.subtitle")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={badgeVariant} role="status">
              {badgeLabel}
            </Badge>
            {installed === true && page.status?.version && (
              <Badge variant="outline" className="font-mono">
                {page.status.version}
              </Badge>
            )}
          </div>
        </header>

        {page.statusError && (
          <div
            role="alert"
            className="border-destructive/40 bg-destructive/5 text-foreground flex flex-wrap items-start gap-2 rounded-lg border px-3 py-2 text-sm"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red-600 dark:text-red-400" />
            <span className="min-w-0 flex-1 break-words">
              {page.status ? t("scoop.error.statusStale") : t("scoop.error.status")}{" "}
              <span className="break-all">{page.statusError}</span>
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={page.loading}
              onClick={() => void page.refresh()}
            >
              {t("scoop.common.retry")}
            </Button>
          </div>
        )}

        {page.restartNeeded && (
          <div className="border-border bg-muted/40 flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 text-sm">
            <span className="min-w-48 flex-1">{t("scoop.restart.message")}</span>
            <Button size="sm" onClick={page.relaunchApp}>
              {t("scoop.restart.button")}
            </Button>
          </div>
        )}

        {page.loading && !page.status ? (
          <ScoopLoadingScreen />
        ) : !page.status ? (
          page.statusError ? null : (
            <div className="min-h-0 flex-1 overflow-auto">
              <ScoopInstallPanel page={page} />
            </div>
          )
        ) : !installed ? (
          <div className="min-h-0 flex-1 overflow-auto">
            <ScoopInstallPanel page={page} />
          </div>
        ) : (
          <Tabs
            value={tab}
            onValueChange={(value) => {
              if (isScoopTab(value)) setTab(value);
            }}
            className="min-h-0 flex-1 gap-2"
          >
            <TabsList
              aria-label={t("scoop.title")}
              className="page-tabs h-auto min-h-9 max-w-full shrink-0 flex-wrap justify-start gap-y-1 @max-xl:[&>button]:px-1.5 @max-xl:[&>button]:text-xs"
            >
              <TabsTrigger value="overview">{t("scoop.tabs.overview")}</TabsTrigger>
              <TabsTrigger value="search">{t("scoop.tabs.search")}</TabsTrigger>
              <TabsTrigger value="buckets">{t("scoop.tabs.buckets")}</TabsTrigger>
              <TabsTrigger value="tray">{t("scoop.tabs.tray")}</TabsTrigger>
              <TabsTrigger value="diagnostics">{t("scoop.tabs.diagnostics")}</TabsTrigger>
              <TabsTrigger value="settings">{t("scoop.tabs.settings")}</TabsTrigger>
            </TabsList>

            <TabsContent value="overview" className="min-h-0 flex-1 overflow-auto">
              <ScoopOverviewPanel page={page} />
            </TabsContent>
            <TabsContent value="search" className="min-h-0 flex-1 overflow-auto">
              <ScoopSearchPanel page={page} />
            </TabsContent>
            <TabsContent value="buckets" className="min-h-0 flex-1 overflow-auto">
              <ScoopBucketsPanel page={page} />
            </TabsContent>
            <TabsContent value="tray" className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <ScoopTrayPanel />
            </TabsContent>
            <TabsContent value="diagnostics" className="min-h-0 flex-1 overflow-auto">
              <ScoopDiagnosticsPanel page={page} />
            </TabsContent>
            <TabsContent value="settings" className="min-h-0 flex-1 overflow-auto">
              <ScoopSettingsPanel page={page} />
            </TabsContent>
          </Tabs>
        )}

        <ScoopDetailSheet page={page} />
        <ScoopRunDock page={page} />
      </div>
    </AppShell>
  );
}
