// The global tab: repository state, initialization, scan, pull, push and the
// asset list with its publish entry point.
//
// Data comes only from the frozen hooks; every backend call goes through the
// `agent-sync` command service. The page shell owns the `agent-sync:*` event
// subscriptions, so nothing here listens again.

import {
  AlertTriangle,
  CloudDownload,
  CloudUpload,
  RefreshCw,
  ScanSearch,
  Send,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import {
  agentSyncAbort,
  agentSyncErrorKey,
  agentSyncInit,
  agentSyncPull,
  agentSyncPush,
  agentSyncScan,
  isAgentSyncError,
  type AssetKind,
  type AssetSummary,
  type ScanReport,
  type ScanStatus,
  type SyncOutcome,
} from "@/commands";
import { AssetList } from "@/components/agent-sync/asset-list";
import { PublishDialog } from "@/components/agent-sync/publish-dialog";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncAssets } from "@/hooks/use-agent-sync-assets";
import { useAgentSyncStatus } from "@/hooks/use-agent-sync-status";
import { cn } from "@/lib/utils";

const SCAN_STATUS_ORDER: ScanStatus[] = ["new", "changed", "conflict", "unchanged", "skipped"];

const SCAN_STATUS_KEYS: Record<ScanStatus, string> = {
  new: "agent-sync.scan.status.new",
  changed: "agent-sync.scan.status.changed",
  unchanged: "agent-sync.scan.status.unchanged",
  conflict: "agent-sync.scan.status.conflict",
  skipped: "agent-sync.scan.status.skipped",
};

const SCAN_STATUS_CLASSES: Record<ScanStatus, string> = {
  new: "text-emerald-700 dark:text-emerald-400",
  changed: "text-sky-700 dark:text-sky-400",
  conflict: "text-destructive",
  unchanged: "text-muted-foreground",
  skipped: "text-muted-foreground",
};

const SCAN_BADGE_CLASSES: Record<ScanStatus, string> = {
  new: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  changed: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-400",
  conflict: "border-destructive/40 bg-destructive/10 text-destructive",
  unchanged: "border-border text-muted-foreground",
  skipped: "border-border text-muted-foreground",
};

const KIND_KEYS: Record<AssetKind, string> = {
  skill: "agent-sync.assets.kind.skill",
  mcp: "agent-sync.assets.kind.mcp",
  agent: "agent-sync.assets.kind.agent",
};

function RepoField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-0.5">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-sm break-words">{children}</dd>
    </div>
  );
}

/** The scan result body: counts per status, conflicts with sources and skips. */
function ScanReportView({ report }: { report: ScanReport }) {
  const { t } = useAppTranslation();

  const skippedAssets = report.assets.filter((asset) => asset.status === "skipped");
  const skipped = report.skipped.length > 0 ? report.skipped : [];
  const skippedCount = Math.max(skipped.length, skippedAssets.length);

  const countFor = (status: ScanStatus): number => {
    if (status === "skipped") return skippedCount;
    return report.assets.filter((asset) => asset.status === status).length;
  };

  const hasAny =
    report.assets.length > 0 || report.skipped.length > 0 || report.conflicts.length > 0;

  if (!hasAny) {
    return <p className="text-muted-foreground text-sm">{t("agent-sync.scan.empty")}</p>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {SCAN_STATUS_ORDER.map((status) => {
          const count = countFor(status);
          if (count === 0) return null;

          return (
            <Badge key={status} variant="outline" className={SCAN_BADGE_CLASSES[status]}>
              {t(SCAN_STATUS_KEYS[status])}
              <span className="ml-1 tabular-nums">{count}</span>
            </Badge>
          );
        })}
      </div>

      {SCAN_STATUS_ORDER.map((status) => {
        const assets = report.assets.filter((asset) => asset.status === status);
        const isConflict = status === "conflict";
        const isSkipped = status === "skipped";

        if (isSkipped) {
          if (skippedCount === 0) return null;
        } else if (assets.length === 0 && !(isConflict && report.conflicts.length > 0)) {
          return null;
        }

        return (
          <section key={status} className="space-y-1.5">
            <h3 className={cn("text-sm font-medium", SCAN_STATUS_CLASSES[status])}>
              {t(SCAN_STATUS_KEYS[status])}
            </h3>

            {isSkipped && skipped.length > 0 ? (
              <ul className="space-y-1">
                {skipped.map((entry, index) => (
                  <li
                    key={`${entry}:${index}`}
                    className="border-border text-muted-foreground rounded-md border px-3 py-1.5 font-mono text-xs break-all"
                  >
                    {entry}
                  </li>
                ))}
              </ul>
            ) : (
              <ul className="space-y-1">
                {assets.map((asset) => (
                  <li
                    key={`${asset.kind}:${asset.id}`}
                    className="border-border flex flex-wrap items-baseline gap-2 rounded-md border px-3 py-1.5 text-xs"
                  >
                    <Badge variant="outline">{t(KIND_KEYS[asset.kind])}</Badge>
                    <span className="font-mono">{asset.id}</span>
                    <span className="text-muted-foreground">
                      {t("agent-sync.scan.source")}: {asset.source}
                    </span>
                    {isConflict && asset.conflicts.length > 0 && (
                      <span className="text-destructive w-full font-mono text-[11px] break-all">
                        {asset.conflicts.join(", ")}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {isConflict && assets.length === 0 && report.conflicts.length > 0 && (
              <ul className="space-y-1">
                {report.conflicts.map((entry, index) => (
                  <li
                    key={`${entry}:${index}`}
                    className="border-destructive/40 text-destructive rounded-md border px-3 py-1.5 font-mono text-xs break-all"
                  >
                    {entry}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

export function GlobalTab() {
  const { t } = useAppTranslation();
  const status = useAgentSyncStatus();
  const assets = useAgentSyncAssets();

  const [initRemote, setInitRemote] = useState("");
  const [initializing, setInitializing] = useState(false);

  const [scanning, setScanning] = useState(false);
  const [scanReport, setScanReport] = useState<ScanReport | null>(null);
  const [scanOpen, setScanOpen] = useState(false);
  const [overwriteOpen, setOverwriteOpen] = useState(false);

  const [pulling, setPulling] = useState(false);
  const [pullOutcome, setPullOutcome] = useState<SyncOutcome | null>(null);
  const [pullOpen, setPullOpen] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [publishTarget, setPublishTarget] = useState<AssetSummary | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [abortTarget, setAbortTarget] = useState<AssetSummary | null>(null);
  const [aborting, setAborting] = useState(false);
  const [detailVersion, setDetailVersion] = useState(0);

  const repo = status.data?.repo ?? null;
  const initialized = repo?.initialized ?? false;
  const busy = initializing || scanning || pulling || pushBusy;

  const selected = useMemo(() => {
    if (selectedKey === null) return null;
    return assets.data?.find((asset) => `${asset.kind}:${asset.id}` === selectedKey) ?? null;
  }, [assets.data, selectedKey]);

  const refreshAll = () => {
    status.refresh();
    assets.refresh();
    setDetailVersion((version) => version + 1);
  };

  const showError = (cause: unknown) => {
    console.error("Agent-sync action failed:", cause);
    toast.error(t(agentSyncErrorKey(isAgentSyncError(cause) ? cause.code : "unknown")));
  };

  const handleInit = async () => {
    setInitializing(true);

    try {
      await agentSyncInit(initRemote.trim() === "" ? null : initRemote.trim());
      setInitRemote("");
      refreshAll();
      toast.success(t("agent-sync.repo.initialized"));
    } catch (cause: unknown) {
      showError(cause);
    } finally {
      setInitializing(false);
    }
  };

  const runScan = async (overwrite: boolean) => {
    setScanning(true);

    try {
      const report = await agentSyncScan({ overwrite });
      setScanReport(report);
      setScanOpen(true);
      assets.refresh();
      setDetailVersion((version) => version + 1);
    } catch (cause: unknown) {
      showError(cause);
    } finally {
      setScanning(false);
    }
  };

  const handlePull = async () => {
    setPulling(true);

    try {
      const outcome = await agentSyncPull();
      status.refresh();
      assets.refresh();
      setDetailVersion((version) => version + 1);

      if (outcome.needsConfirm) {
        setPullOutcome(outcome);
        setPullOpen(true);
      } else if (outcome.pulled) {
        toast.success(t("agent-sync.pull.done"));
      } else {
        toast.info(t("agent-sync.pull.none"));
      }
    } catch (cause: unknown) {
      showError(cause);
    } finally {
      setPulling(false);
    }
  };

  const handlePush = async () => {
    setPushBusy(true);

    try {
      const outcome = await agentSyncPush();
      status.refresh();

      if (outcome.pushed) {
        toast.success(t("agent-sync.repo.pushDone"));
      } else {
        toast.info(t("agent-sync.repo.pushNothing"));
      }
    } catch (cause: unknown) {
      showError(cause);
    } finally {
      setPushBusy(false);
    }
  };

  const openPublish = (asset: AssetSummary) => {
    setPublishTarget(asset);
    setPublishOpen(true);
  };

  const handleAbort = async () => {
    const target = abortTarget;
    if (target === null) return;

    setAborting(true);

    try {
      await agentSyncAbort(target.kind, target.id);
      toast.success(t("agent-sync.assets.aborted"));
      setAbortTarget(null);
      refreshAll();
    } catch (cause: unknown) {
      showError(cause);
    } finally {
      setAborting(false);
    }
  };

  const renderRepoSection = () => {
    if (status.loading && repo === null) {
      return (
        <section className="border-border bg-card shadow-soft rounded-lg border p-4">
          <p className="text-muted-foreground text-sm">{t("agent-sync.loading")}</p>
        </section>
      );
    }

    if (status.error === "repo-schema-unsupported") {
      return (
        <section className="border-destructive/40 bg-destructive/5 rounded-lg border p-4">
          <div className="flex items-start gap-2">
            <AlertTriangle className="text-destructive mt-0.5 size-4 shrink-0" />
            <div className="space-y-1">
              <h2 className="text-destructive text-sm font-medium">
                {t("agent-sync.repo.blocked")}
              </h2>
              <p className="text-muted-foreground text-sm">{t("agent-sync.repo.blockedHint")}</p>
              <p className="text-muted-foreground text-xs">
                {t(agentSyncErrorKey("repo-schema-unsupported"))}
              </p>
            </div>
          </div>
        </section>
      );
    }

    const uninitialized =
      status.error === "repo-not-initialized" || (repo !== null && !repo.initialized);

    if (uninitialized) {
      return (
        <section className="border-border bg-card shadow-soft space-y-3 rounded-lg border p-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-medium">{t("agent-sync.repo.title")}</h2>
            <Badge variant="outline">{t("agent-sync.repo.uninitialized")}</Badge>
          </div>
          <p className="text-muted-foreground text-sm">{t("agent-sync.repo.uninitializedHint")}</p>
          <div className="space-y-1.5">
            <Label htmlFor="agent-sync-init-remote">{t("agent-sync.repo.remote")}</Label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id="agent-sync-init-remote"
                value={initRemote}
                placeholder={t("agent-sync.repo.remotePlaceholder")}
                onChange={(event) => setInitRemote(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !initializing) {
                    event.preventDefault();
                    void handleInit();
                  }
                }}
                disabled={initializing}
              />
              <Button onClick={() => void handleInit()} disabled={initializing}>
                {initializing ? t("agent-sync.repo.initializing") : t("agent-sync.repo.initialize")}
              </Button>
            </div>
          </div>
        </section>
      );
    }

    if (status.error !== null) {
      return (
        <section className="border-destructive/40 bg-destructive/5 rounded-lg border p-4">
          <div className="flex flex-wrap items-center gap-2">
            <AlertTriangle className="text-destructive size-4 shrink-0" />
            <span className="text-destructive min-w-0 flex-1 text-sm">
              {t(agentSyncErrorKey(status.error))}
            </span>
            <Button variant="outline" size="sm" onClick={refreshAll} disabled={status.loading}>
              <RefreshCw className={status.loading ? "animate-spin" : undefined} />
              {t("agent-sync.common.retry")}
            </Button>
          </div>
        </section>
      );
    }

    if (repo === null || !repo.initialized) {
      return (
        <section className="border-border bg-card shadow-soft rounded-lg border p-4">
          <p className="text-muted-foreground text-sm">{t("agent-sync.loading")}</p>
        </section>
      );
    }

    return (
      <section className="border-border bg-card shadow-soft space-y-3 rounded-lg border p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium">{t("agent-sync.repo.title")}</h2>
          <Badge
            variant="outline"
            className={
              repo.clean
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400"
            }
          >
            {repo.clean ? t("agent-sync.repo.clean") : t("agent-sync.repo.dirty")}
          </Badge>
        </div>

        <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <RepoField label={t("agent-sync.repo.path")}>
            <span className="font-mono text-xs break-all select-text">{repo.path}</span>
          </RepoField>
          <RepoField label={t("agent-sync.repo.remote")}>
            <span className="font-mono text-xs break-all select-text">
              {repo.remote ?? t("agent-sync.repo.none")}
            </span>
          </RepoField>
          <RepoField label={t("agent-sync.repo.branch")}>
            <span className="font-mono text-xs">{repo.branch}</span>
          </RepoField>
          <RepoField label={t("agent-sync.repo.head")}>
            <span className="font-mono text-xs">{repo.head ?? t("agent-sync.repo.none")}</span>
          </RepoField>
        </dl>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void runScan(false)} disabled={busy}>
            <ScanSearch className={scanning ? "animate-spin" : undefined} />
            {scanning ? t("agent-sync.scan.scanning") : t("agent-sync.scan.action")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => void handlePull()} disabled={busy}>
            <CloudDownload className={pulling ? "animate-pulse" : undefined} />
            {pulling ? t("agent-sync.repo.pulling") : t("agent-sync.repo.pull")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => void handlePush()} disabled={busy}>
            <CloudUpload className={pushBusy ? "animate-pulse" : undefined} />
            {pushBusy ? t("agent-sync.repo.pushing") : t("agent-sync.repo.push")}
          </Button>
          <Button
            size="sm"
            onClick={() => selected !== null && openPublish(selected)}
            disabled={busy || selected === null || selected.state === "deleted"}
          >
            <Send />
            {t("agent-sync.publish.title")}
          </Button>
          <span className="text-muted-foreground min-w-0 text-xs break-words">
            {selected !== null
              ? `${selected.name || selected.id} · ${selected.version}`
              : t("agent-sync.assets.selectHint")}
          </span>
        </div>
      </section>
    );
  };

  const hasConflicts =
    scanReport !== null &&
    (scanReport.conflicts.length > 0 ||
      scanReport.assets.some((asset) => asset.status === "conflict"));
  const pullChanged = pullOutcome?.changed ?? [];

  return (
    <div className="space-y-4">
      {renderRepoSection()}

      {initialized && status.error === null && (
        <AssetList
          assets={assets.data}
          loading={assets.loading}
          error={assets.error}
          selected={selected}
          refreshKey={detailVersion}
          onSelect={(asset) => setSelectedKey(`${asset.kind}:${asset.id}`)}
          onPublish={openPublish}
          onAbort={setAbortTarget}
          onRetry={() => {
            assets.refresh();
            setDetailVersion((version) => version + 1);
          }}
        />
      )}

      <Dialog open={scanOpen} onOpenChange={setScanOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("agent-sync.scan.title")}</DialogTitle>
            <DialogDescription>
              {scanReport === null
                ? t("agent-sync.scan.title")
                : t("agent-sync.scan.summary", {
                    assets: scanReport.assets.length,
                    skipped: scanReport.skipped.length,
                  })}
            </DialogDescription>
          </DialogHeader>

          {scanReport !== null && <ScanReportView report={scanReport} />}

          {scanning && (
            <p className="text-muted-foreground text-xs">{t("agent-sync.scan.scanning")}</p>
          )}

          <DialogFooter>
            {hasConflicts && (
              <Button variant="outline" onClick={() => setOverwriteOpen(true)} disabled={scanning}>
                {t("agent-sync.scan.overwrite")}
              </Button>
            )}
            <Button variant="outline" onClick={() => setScanOpen(false)} disabled={scanning}>
              {t("agent-sync.common.close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={overwriteOpen} onOpenChange={setOverwriteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("agent-sync.scan.overwriteConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("agent-sync.scan.overwriteConfirmDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={scanning}>
              {t("agent-sync.common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={scanning}
              onClick={() => {
                setOverwriteOpen(false);
                void runScan(true);
              }}
            >
              {t("agent-sync.scan.overwriteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={pullOpen} onOpenChange={setPullOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{t("agent-sync.pull.title")}</DialogTitle>
          </DialogHeader>

          {pullOutcome !== null && pullOutcome.needsConfirm ? (
            <div className="space-y-3">
              <p className="text-sm">{t("agent-sync.pull.needsConfirm")}</p>
              <p className="text-muted-foreground text-xs">{t("agent-sync.pull.confirmHint")}</p>
              {pullChanged.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[420px] border-collapse text-sm">
                    <thead>
                      <tr className="bg-muted/40 text-muted-foreground text-left text-xs">
                        <th className="px-3 py-2 font-medium">{t("agent-sync.pull.asset")}</th>
                        <th className="px-3 py-2 font-medium">
                          {t("agent-sync.assets.columns.version")}
                        </th>
                        <th className="px-3 py-2 font-medium">{t("agent-sync.pull.change")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pullChanged.map((change) => (
                        <tr
                          key={`${change.kind}:${change.id}`}
                          className="border-border border-t align-top"
                        >
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge variant="outline">{t(KIND_KEYS[change.kind])}</Badge>
                              <span className="font-mono text-xs">{change.id}</span>
                            </div>
                          </td>
                          <td className="px-3 py-2 font-mono text-xs">{change.version}</td>
                          <td className="px-3 py-2 text-xs">{change.change}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : (
            <p className="text-sm">
              {pullOutcome?.pulled ? t("agent-sync.pull.done") : t("agent-sync.pull.none")}
            </p>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setPullOpen(false)}>
              {t("agent-sync.common.close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <PublishDialog
        asset={publishTarget}
        open={publishOpen}
        onOpenChange={(open) => {
          setPublishOpen(open);
          if (!open) setPublishTarget(null);
        }}
        onChanged={() => {
          refreshAll();
        }}
      />

      <AlertDialog
        open={abortTarget !== null}
        onOpenChange={(open) => {
          if (!open && !aborting) setAbortTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("agent-sync.assets.abortConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("agent-sync.assets.abortConfirmDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={aborting}>
              {t("agent-sync.common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={aborting}
              onClick={(event) => {
                event.preventDefault();
                void handleAbort();
              }}
            >
              {aborting ? t("agent-sync.assets.aborting") : t("agent-sync.assets.abortConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
