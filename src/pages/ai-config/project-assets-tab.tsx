// The project assets tab: one project store (`repo-<projectId>`) at a time.
//
// A project store is a worktree of the main repository on an orphan branch
// named after the project id. The store is created when the project is saved,
// and installing into the project forks the selected assets from the main
// store. This tab shows the store's status card and the same asset workspace
// the global tab uses, over the project store's own branch and versions.

import { AlertTriangle, FolderGit2, GitBranch, RefreshCw, Upload } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  agentSyncErrorKey,
  agentSyncProjectAbort,
  agentSyncProjectAssetDetail,
  agentSyncProjectAssets,
  agentSyncProjectCheck,
  agentSyncProjectPublish,
  agentSyncProjectPush,
  agentSyncProjectStoreStatus,
  agentSyncProjectSupportedAgentsSet,
  isAgentSyncError,
  type AgentSyncActionError,
  type AssetKind,
  type AssetSummary,
  type InstallMapEntry,
  type ProjectAssetSummary,
  type ProjectStoreStatus,
} from "@/commands";
import { AssetWorkspace, type AssetWorkspaceSource } from "@/components/agent-sync/asset-workspace";
import { PublishDialog, type PublishBackend } from "@/components/agent-sync/publish-dialog";
import { PathText, ToneBadge } from "@/components/agent-sync/display";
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
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncPage } from "./context";

/** The project list has no description column; the workspace needs one. */
function toSummary(asset: ProjectAssetSummary): AssetSummary {
  return {
    kind: asset.kind,
    id: asset.id,
    name: asset.name,
    version: asset.version,
    state: asset.state,
    description: "",
  };
}

/** One ledger entry narrowed to this project's targets, or nothing. */
function projectEntries(
  entries: InstallMapEntry[] | undefined,
  projectId: string,
  kind: AssetKind,
  id: string
): InstallMapEntry[] {
  const result: InstallMapEntry[] = [];
  for (const entry of entries ?? []) {
    if (entry.assetType !== kind || entry.assetId !== id) continue;
    if (entry.sourceScope !== "project" || entry.sourceProjectId !== projectId) continue;
    const targets = entry.targets.filter(
      (target) => target.scope === "project" && target.projectId === projectId
    );
    if (targets.length > 0) result.push({ ...entry, targets });
  }
  return result;
}

export function ProjectAssetsTab() {
  const { t } = useAppTranslation();
  const { status, openInstall, syncTick } = useAgentSyncPage();

  const projects = useMemo(() => status.data?.global.projects ?? [], [status.data]);
  const [projectId, setProjectId] = useState("");
  const [storeStatus, setStoreStatus] = useState<ProjectStoreStatus | null>(null);
  const [assets, setAssets] = useState<AssetSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<AgentSyncActionError | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [ticket, setTicket] = useState(0);
  const [pushing, setPushing] = useState(false);

  const [publishTarget, setPublishTarget] = useState<AssetSummary | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [abortTarget, setAbortTarget] = useState<AssetSummary | null>(null);
  const [aborting, setAborting] = useState(false);
  const abortBusyRef = useRef(false);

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

  // A different project must not render the previous store while loading, but
  // a refresh of the same project keeps the workspace (and its selection).
  const loadedProjectIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (projectId === "") {
      loadedProjectIdRef.current = null;
      setStoreStatus(null);
      setAssets(null);
      setError(null);
      setErrorDetail(null);
      setLoading(false);
      return;
    }

    if (loadedProjectIdRef.current !== projectId) {
      loadedProjectIdRef.current = projectId;
      setStoreStatus(null);
      setAssets(null);
    }

    let disposed = false;
    setLoading(true);
    setError(null);
    setErrorDetail(null);

    // The status comes first: an uninitialized store must show its own
    // prompt, and listing a store that does not exist would only error.
    agentSyncProjectStoreStatus(projectId)
      .then(async (nextStatus) => {
        if (disposed) return;
        setStoreStatus(nextStatus);
        if (!nextStatus.initialized) {
          setAssets(null);
          return;
        }
        const nextAssets = await agentSyncProjectAssets(projectId);
        if (!disposed) setAssets(nextAssets.map(toSummary));
      })
      .catch((cause: unknown) => {
        if (disposed) return;
        console.error("Failed to load the project store:", cause);
        setStoreStatus(null);
        setAssets(null);
        setError(isAgentSyncError(cause) ? cause.code : "unknown");
        setErrorDetail(isAgentSyncError(cause) ? cause.message : null);
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });

    return () => {
      disposed = true;
    };
  }, [projectId, ticket, syncTick]);

  const selectedProject = useMemo(
    () => projects.find((project) => project.id === projectId) ?? null,
    [projects, projectId]
  );

  const statusData = status.data;

  const source = useMemo<AssetWorkspaceSource | null>(() => {
    if (projectId === "" || storeStatus === null) return null;
    return {
      storePath: storeStatus.path,
      assets: { data: assets, loading, error, refresh },
      loadDetail: (kind, id) => agentSyncProjectAssetDetail(projectId, kind, id),
      saveSupportedAgents: (kind, id, agents) =>
        agentSyncProjectSupportedAgentsSet(projectId, kind, id, agents),
      installedEntries: (kind, id) =>
        projectEntries(statusData?.global.installMap, projectId, kind, id),
      installedStates: (kind, id) =>
        (statusData?.installStates ?? []).filter(
          (state) =>
            state.assetType === kind &&
            state.assetId === id &&
            state.scope === "project" &&
            state.projectId === projectId
        ),
      // Installed is asset-level: a target in the global scope or another
      // project still means the asset is installed on this machine.
      isInstalled: (kind, id) =>
        (statusData?.installStates ?? []).some(
          (state) => state.assetType === kind && state.assetId === id
        ),
      uninstallSource: { scope: "project", projectId },
      onInstall: (selection) =>
        openInstall(selection, { sourceProjectId: projectId, targetProjectId: projectId }),
      canUninstall: false,
      installTargets: statusData?.global.installTargets ?? [],
      onChanged: status.refresh,
      openInstallTab: () =>
        openInstall([], { sourceProjectId: projectId, targetProjectId: projectId }),
    };
  }, [
    assets,
    error,
    loading,
    openInstall,
    projectId,
    refresh,
    status.refresh,
    statusData,
    storeStatus,
  ]);

  const backend = useMemo<PublishBackend>(
    () => ({
      check: (request) => agentSyncProjectCheck(projectId, request),
      publish: (request) => agentSyncProjectPublish(projectId, request),
      push: () => agentSyncProjectPush(projectId),
    }),
    [projectId]
  );

  const projectName = (id: string) =>
    statusData?.global.projects.find((project) => project.id === id)?.name || id;

  const showError = (cause: unknown) => {
    console.error("Agent-sync project action failed:", cause);
    const code = isAgentSyncError(cause) ? cause.code : "unknown";
    setError(code);
    setErrorDetail(isAgentSyncError(cause) ? cause.message : null);
    toast.error(t(agentSyncErrorKey(code)));
  };

  const handlePush = async () => {
    if (projectId === "") return;
    setPushing(true);

    try {
      const outcome = await agentSyncProjectPush(projectId);
      if (outcome.pushed) {
        toast.success(t("agent-sync.projectAssets.pushed"));
      } else if (outcome.message === "nothing to push") {
        toast.info(t("agent-sync.repo.pushNothing"));
      } else {
        toast.warning(t("agent-sync.projectAssets.pushFailed"));
      }
      refresh();
    } catch (cause: unknown) {
      showError(cause);
    } finally {
      setPushing(false);
    }
  };

  const handleAbort = async () => {
    const target = abortTarget;
    if (target === null || projectId === "" || abortBusyRef.current) return;

    abortBusyRef.current = true;
    setAborting(true);

    try {
      await agentSyncProjectAbort(projectId, target.kind, target.id);
      toast.success(t("agent-sync.assets.aborted"));
      setAbortTarget(null);
      refresh();
    } catch (cause: unknown) {
      showError(cause);
    } finally {
      abortBusyRef.current = false;
      setAborting(false);
    }
  };

  const renderStoreStrip = () => {
    if (projectId === "") return null;
    if (loading && storeStatus === null) {
      return <Skeleton className="h-16 w-full shrink-0" />;
    }
    if (storeStatus === null) return null;

    if (!storeStatus.initialized) {
      return (
        <section className="border-border bg-card flex shrink-0 flex-col gap-1 rounded-lg border border-dashed px-4 py-3">
          <h3 className="text-sm font-semibold">{t("agent-sync.projectAssets.notInitialized")}</h3>
          <p className="text-muted-foreground text-xs">
            {t("agent-sync.projectAssets.notInitializedHint")}
          </p>
        </section>
      );
    }

    return (
      <section className="bg-card shadow-soft short:gap-1 short:py-1.5 flex shrink-0 flex-col gap-2 rounded-lg border px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <GitBranch className="text-muted-foreground size-4" />
          <span className="min-w-0 font-mono text-sm break-all">{storeStatus.branch}</span>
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
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground font-mono text-xs">
              {t("agent-sync.projectAssets.head")}: {storeStatus.head?.slice(0, 8) ?? "—"}
            </span>
            {storeStatus.remote !== null ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handlePush()}
                disabled={pushing || storeStatus.commitsAhead === 0}
              >
                <Upload className={pushing ? "animate-pulse" : undefined} />
                {pushing ? t("agent-sync.repo.pushing") : t("agent-sync.projectAssets.push")}
              </Button>
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex">
                    <Button variant="outline" size="sm" disabled>
                      <Upload />
                      {t("agent-sync.projectAssets.push")}
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {t("agent-sync.projectAssets.noRemote")}
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>
        <PathText path={storeStatus.path} maxLength={96} copyable />
        {storeStatus.remote === null && (
          <p className="text-muted-foreground text-xs">{t("agent-sync.projectAssets.noRemote")}</p>
        )}
      </section>
    );
  };

  const renderWorkspace = () => {
    if (projectId === "") {
      return (
        <section className="border-border bg-card flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-12 text-center">
          <p className="text-muted-foreground text-sm">
            {t("agent-sync.projectAssets.selectProject")}
          </p>
        </section>
      );
    }

    if (source === null || storeStatus === null || !storeStatus.initialized) return null;

    return (
      <AssetWorkspace
        source={source}
        projectName={projectName}
        onPublish={(asset) => {
          setPublishTarget(asset);
          setPublishOpen(true);
        }}
        onAbort={setAbortTarget}
      />
    );
  };

  if (status.data === null) {
    if (status.loading || status.error === null) {
      return (
        <p role="status" className="text-muted-foreground text-sm">
          {t("agent-sync.loading")}
        </p>
      );
    }
    return (
      <section
        role="alert"
        className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm"
      >
        <AlertTriangle className="text-destructive size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 wrap-anywhere">{t(agentSyncErrorKey(status.error))}</span>
        <Button variant="outline" size="sm" onClick={status.refresh}>
          {t("agent-sync.common.retry")}
        </Button>
      </section>
    );
  }

  if (projects.length === 0) {
    return (
      <section className="border-border bg-card flex min-h-full flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-12 text-center">
        <span className="bg-muted text-muted-foreground flex size-11 items-center justify-center rounded-full">
          <FolderGit2 className="size-5" />
        </span>
        <p className="text-muted-foreground text-sm">{t("agent-sync.projectAssets.noProjects")}</p>
      </section>
    );
  }

  return (
    <div className="short:gap-2 flex h-full flex-col gap-3">
      <section className="bg-card shadow-soft short:py-1.5 flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3">
        <div className="short:hidden min-w-0 flex-[1_1_20rem]">
          <h2 className="text-sm font-semibold">{t("agent-sync.projectAssets.title")}</h2>
          <p className="text-muted-foreground mt-0.5 text-xs">
            {t("agent-sync.projectAssets.description")}
          </p>
        </div>
        <div className="flex min-w-0 flex-[1_1_24rem] flex-wrap items-center justify-end gap-2">
          <div className="flex min-w-0 flex-[1_1_10rem] items-center gap-2">
            <Label
              htmlFor="agent-sync-project-assets-project"
              className="text-muted-foreground text-xs"
            >
              {t("agent-sync.projectAssets.project")}
            </Label>
            <Select value={projectId} onValueChange={setProjectId}>
              <SelectTrigger
                id="agent-sync-project-assets-project"
                title={selectedProject?.name || selectedProject?.id}
                size="sm"
                className="min-w-0 flex-1 text-xs"
              >
                <SelectValue placeholder={t("agent-sync.projectAssets.selectProject")}>
                  {selectedProject && (
                    <span className="truncate">{selectedProject.name || selectedProject.id}</span>
                  )}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {projects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      <span className="min-w-0 break-words whitespace-normal">
                        {project.name || project.id}
                      </span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={refresh}
            disabled={loading || projectId === ""}
            aria-busy={loading}
          >
            <RefreshCw className={loading ? "animate-spin" : undefined} />
            {loading
              ? t("agent-sync.projectAssets.refreshing")
              : t("agent-sync.projectAssets.refresh")}
          </Button>
        </div>
      </section>

      {selectedProject !== null && (
        <p className="text-muted-foreground shrink-0 px-1 text-xs wrap-anywhere">
          {selectedProject.name || selectedProject.id} ·{" "}
          {selectedProject.root.trim() === "" ? (
            <span className="text-amber-700 dark:text-amber-400">
              {t("agent-sync.project.unbound")}
            </span>
          ) : (
            <span className="font-mono">{selectedProject.root}</span>
          )}
        </p>
      )}

      {error !== null && (
        <section className="border-destructive/40 bg-destructive/5 flex shrink-0 items-start gap-2 rounded-lg border px-3 py-2">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red-600 dark:text-red-400" />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-foreground text-sm break-words">{t(agentSyncErrorKey(error))}</p>
            {errorDetail && (
              <p className="text-muted-foreground font-mono text-xs break-all">{errorDetail}</p>
            )}
          </div>
        </section>
      )}

      {renderStoreStrip()}
      {renderWorkspace()}

      <div className="text-muted-foreground flex shrink-0 flex-col gap-1 px-1 text-xs">
        <p className="short:block hidden">{t("agent-sync.projectAssets.description")}</p>
        <p>{t("agent-sync.projectAssets.todoDelete")}</p>
      </div>

      <PublishDialog
        asset={publishTarget}
        open={publishOpen}
        onOpenChange={(open) => {
          setPublishOpen(open);
          if (!open) setPublishTarget(null);
        }}
        backend={backend}
        onChanged={refresh}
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
            {abortTarget !== null && (
              <dl className="border-border bg-muted/30 grid gap-1 rounded-md border px-3 py-2 text-left text-xs">
                <div className="flex flex-wrap gap-x-2">
                  <dt className="text-muted-foreground shrink-0">
                    {t("agent-sync.assets.abortScope")}
                  </dt>
                  <dd className="text-foreground min-w-0 break-all">
                    {t("agent-sync.assets.abortScopeProject", {
                      name: projectName(projectId) || projectId,
                    })}
                  </dd>
                </div>
                <div className="flex flex-wrap gap-x-2">
                  <dt className="text-muted-foreground shrink-0">
                    {t("agent-sync.assets.abortAsset")}
                  </dt>
                  <dd className="text-foreground min-w-0 break-all">
                    {abortTarget.name || abortTarget.id}
                  </dd>
                </div>
                <div className="flex flex-wrap gap-x-2">
                  <dt className="text-muted-foreground shrink-0">ID</dt>
                  <dd className="text-foreground min-w-0 font-mono break-all">{abortTarget.id}</dd>
                </div>
                <div className="flex flex-wrap gap-x-2">
                  <dt className="text-muted-foreground shrink-0">
                    {t("agent-sync.assets.abortVersion")}
                  </dt>
                  <dd className="font-mono">{abortTarget.version}</dd>
                </div>
              </dl>
            )}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={aborting} autoFocus>
              {t("agent-sync.common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={aborting}
              className={buttonVariants({ variant: "destructive" })}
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
