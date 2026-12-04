// The project assets tab: one project store (`repo-<projectId>`) at a time.
//
// A project store is a worktree of the main repository on an orphan branch
// named after the project id. Installing into the project creates it and forks
// the selected assets from the main store; this tab shows the store's status,
// the forked asset list, and the two per-asset actions: re-fork from the main
// store and publish to the project branch.

import { FolderGit2, GitBranch, RefreshCw, Upload } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  agentSyncErrorKey,
  agentSyncProjectAssets,
  agentSyncProjectFork,
  agentSyncProjectPublish,
  agentSyncProjectStoreStatus,
  isAgentSyncError,
  type AgentSyncActionError,
  type ProjectAssetSummary,
  type ProjectStoreStatus,
} from "@/commands";
import { KindBadge, PathText, StateBadge, ToneBadge } from "@/components/agent-sync/display";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncPage } from "./context";

function assetKey(asset: ProjectAssetSummary): string {
  return `${asset.kind}:${asset.id}`;
}

export function ProjectAssetsTab() {
  const { t } = useAppTranslation();
  const { status } = useAgentSyncPage();

  const projects = useMemo(() => status.data?.global.projects ?? [], [status.data]);
  const [projectId, setProjectId] = useState("");
  const [storeStatus, setStoreStatus] = useState<ProjectStoreStatus | null>(null);
  const [assets, setAssets] = useState<ProjectAssetSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<AgentSyncActionError | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [ticket, setTicket] = useState(0);

  // Keep one project selected so the tab renders its store without an extra
  // click; a removed project falls back to the first one.
  useEffect(() => {
    if (projects.length === 0) {
      if (projectId !== "") setProjectId("");
      return;
    }
    if (!projects.some((project) => project.id === projectId)) {
      setProjectId(projects[0].id);
    }
  }, [projects, projectId]);

  const refresh = useCallback(() => setTicket((value) => value + 1), []);

  useEffect(() => {
    if (projectId === "") {
      setStoreStatus(null);
      setAssets([]);
      setError(null);
      setErrorDetail(null);
      return;
    }

    let disposed = false;
    setLoading(true);
    setError(null);
    setErrorDetail(null);

    Promise.all([agentSyncProjectStoreStatus(projectId), agentSyncProjectAssets(projectId)])
      .then(([nextStatus, nextAssets]) => {
        if (disposed) return;
        setStoreStatus(nextStatus);
        setAssets(nextAssets);
      })
      .catch((cause: unknown) => {
        if (disposed) return;
        console.error("Failed to load the project store:", cause);
        setError(isAgentSyncError(cause) ? cause.code : "unknown");
        setErrorDetail(isAgentSyncError(cause) ? cause.message : null);
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });

    return () => {
      disposed = true;
    };
  }, [projectId, ticket]);

  const selectedProject = useMemo(
    () => projects.find((project) => project.id === projectId) ?? null,
    [projects, projectId]
  );

  const showError = (cause: unknown) => {
    console.error("Agent-sync project action failed:", cause);
    const code = isAgentSyncError(cause) ? cause.code : "unknown";
    setError(code);
    setErrorDetail(isAgentSyncError(cause) ? cause.message : null);
    toast.error(t(agentSyncErrorKey(code)));
  };

  const forkAsset = async (asset: ProjectAssetSummary) => {
    if (projectId === "") return;
    setBusyKey(assetKey(asset));

    try {
      const outcome = await agentSyncProjectFork(projectId, asset.kind, asset.id);
      const key =
        outcome.action === "created"
          ? "agent-sync.projectAssets.forkCreated"
          : outcome.action === "updated"
            ? "agent-sync.projectAssets.forkUpdated"
            : outcome.action === "noop"
              ? "agent-sync.projectAssets.forkNoop"
              : "agent-sync.projectAssets.forkSkipped";
      if (outcome.action === "skipped") {
        toast.warning(t(key));
      } else {
        toast.success(t(key, { version: outcome.version ?? "" }));
      }
      refresh();
    } catch (cause: unknown) {
      showError(cause);
    } finally {
      setBusyKey(null);
    }
  };

  const publishAsset = async (asset: ProjectAssetSummary) => {
    if (projectId === "") return;
    setBusyKey(assetKey(asset));

    try {
      const outcome = await agentSyncProjectPublish(projectId, {
        kind: asset.kind,
        id: asset.id,
        subject: null,
        bump: "patch",
        allowSecrets: false,
      });
      toast.success(t("agent-sync.projectAssets.published", { version: outcome.version }));
      refresh();
    } catch (cause: unknown) {
      showError(cause);
    } finally {
      setBusyKey(null);
    }
  };

  const renderStoreStrip = () => {
    if (projectId === "") return null;
    if (loading && storeStatus === null) {
      return <Skeleton className="h-16 w-full" />;
    }
    if (storeStatus !== null && !storeStatus.initialized) {
      return (
        <section className="border-border bg-card flex flex-col gap-1 rounded-lg border border-dashed px-4 py-3">
          <h3 className="text-sm font-semibold">{t("agent-sync.projectAssets.notInitialized")}</h3>
          <p className="text-muted-foreground text-xs">
            {t("agent-sync.projectAssets.notInitializedHint")}
          </p>
        </section>
      );
    }
    if (storeStatus === null) return null;

    return (
      <section className="bg-card shadow-soft space-y-2 rounded-lg border px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <GitBranch className="text-muted-foreground size-4" />
          <span className="font-mono text-sm">{storeStatus.branch}</span>
          <ToneBadge tone={storeStatus.clean ? "emerald" : "amber"}>
            {storeStatus.clean
              ? t("agent-sync.projectAssets.clean")
              : t("agent-sync.projectAssets.dirty")}
          </ToneBadge>
          {storeStatus.commitsAhead > 0 && (
            <ToneBadge tone="sky">
              {t("agent-sync.projectAssets.ahead", { count: storeStatus.commitsAhead })}
            </ToneBadge>
          )}
          <span className="text-muted-foreground ml-auto font-mono text-xs">
            {t("agent-sync.projectAssets.head")}: {storeStatus.head?.slice(0, 8) ?? "—"}
          </span>
        </div>
        <PathText path={storeStatus.path} maxLength={96} copyable />
        {storeStatus.remote === null && (
          <p className="text-muted-foreground text-xs">{t("agent-sync.projectAssets.noRemote")}</p>
        )}
      </section>
    );
  };

  const renderAssets = () => {
    if (projectId === "") {
      return (
        <section className="border-border bg-card flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-12 text-center">
          <span className="bg-muted text-muted-foreground flex size-11 items-center justify-center rounded-full">
            <FolderGit2 className="size-5" />
          </span>
          <p className="text-muted-foreground text-sm">
            {projects.length === 0
              ? t("agent-sync.projectAssets.noProjects")
              : t("agent-sync.projectAssets.selectProject")}
          </p>
        </section>
      );
    }

    if (loading && storeStatus === null) {
      return (
        <div className="bg-card space-y-2 rounded-lg border p-3">
          {[0, 1, 2].map((row) => (
            <Skeleton key={row} className="h-12 w-full" />
          ))}
        </div>
      );
    }

    if (assets.length === 0) {
      return (
        <section className="border-border bg-card flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-6 py-10 text-center">
          <p className="text-muted-foreground text-sm">{t("agent-sync.projectAssets.empty")}</p>
        </section>
      );
    }

    return (
      <section className="bg-card shadow-soft overflow-hidden rounded-lg border">
        <ul className="divide-border divide-y">
          {assets.map((asset) => {
            const busy = busyKey === assetKey(asset);
            return (
              <li key={assetKey(asset)} className="space-y-1.5 px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <KindBadge kind={asset.kind} />
                  <span className="min-w-0 truncate text-sm font-medium">{asset.id}</span>
                  <span className="text-muted-foreground font-mono text-xs">v{asset.version}</span>
                  <StateBadge state={asset.state} />
                  <span className="ml-auto flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void forkAsset(asset)}
                      disabled={busy}
                    >
                      <RefreshCw className={busy ? "animate-spin" : undefined} />
                      {t("agent-sync.projectAssets.updateFork")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void publishAsset(asset)}
                      disabled={busy}
                    >
                      <Upload />
                      {t("agent-sync.projectAssets.publish")}
                    </Button>
                  </span>
                </div>
                <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  <span>
                    {t("agent-sync.projectAssets.baseVersion")}:{" "}
                    <span className="font-mono">{asset.baseGlobalVersion ?? "—"}</span>
                  </span>
                  <span>
                    {t("agent-sync.projectAssets.supportedAgents")}:{" "}
                    {asset.supportedAgents.length > 0 ? asset.supportedAgents.join(", ") : "all"}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    );
  };

  return (
    <div className="space-y-3">
      <section className="bg-card shadow-soft flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3">
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-sm font-semibold">{t("agent-sync.projectAssets.title")}</h2>
          <p className="text-muted-foreground text-xs">
            {t("agent-sync.projectAssets.description")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {projects.length > 0 && (
            <div className="flex items-center gap-2">
              <Label className="text-muted-foreground text-xs">
                {t("agent-sync.projectAssets.project")}
              </Label>
              <Select value={projectId} onValueChange={setProjectId}>
                <SelectTrigger className="h-8 w-56 text-xs">
                  <SelectValue placeholder={t("agent-sync.projectAssets.selectProject")} />
                </SelectTrigger>
                <SelectContent>
                  {projects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.name || project.id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={refresh}
            disabled={loading || projectId === ""}
          >
            <RefreshCw className={loading ? "animate-spin" : undefined} />
            {t("agent-sync.common.refresh")}
          </Button>
        </div>
      </section>

      {selectedProject !== null && (
        <p className="text-muted-foreground -mt-1 px-1 text-xs">
          {selectedProject.name || selectedProject.id} ·{" "}
          <span className="font-mono">{selectedProject.root}</span>
        </p>
      )}

      {error !== null && (
        <section className="border-destructive/40 bg-destructive/5 rounded-lg border px-3 py-2">
          <p className="text-destructive text-sm">{t(agentSyncErrorKey(error))}</p>
          {errorDetail && (
            <p className="text-muted-foreground mt-1 font-mono text-xs break-all">{errorDetail}</p>
          )}
        </section>
      )}

      {renderStoreStrip()}
      {renderAssets()}

      <p className="text-muted-foreground px-1 text-xs">
        {t("agent-sync.projectAssets.todoDelete")}
      </p>
    </div>
  );
}
