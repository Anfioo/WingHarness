// The install panel: the asset selection, the target-agent set, a preview of the
// paths an install would write and the uninstall entry point.
//
// The panel starts with an empty selection, so an untouched panel never writes
// or deletes anything. Every backend call goes through the frozen command
// wrappers; the page shell owns the `agent-sync:*` event subscriptions, so this
// component does not listen.

import { AlertTriangle, Download, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  agentSyncErrorKey,
  agentSyncInstall,
  agentSyncInstallPlan,
  agentSyncTargetsSet,
  isAgentSyncError,
  type AgentSyncActionError,
  type AssetKind,
  type AssetState,
  type AssetSummary,
  type InstallMapEntry,
  type InstallOutcome,
  type InstallPlan,
  type InstallScope,
  type InstalledSelection,
  type TrustEntry,
} from "@/commands";
import { AGENT_IDS, InstallTargets } from "@/components/agent-sync/install-targets";
import { UninstallDialog } from "@/components/agent-sync/uninstall-dialog";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncAssets } from "@/hooks/use-agent-sync-assets";
import { useAgentSyncStatus } from "@/hooks/use-agent-sync-status";
import { cn } from "@/lib/utils";

const KIND_ORDER: AssetKind[] = ["skill", "mcp", "agent"];

const KIND_KEYS: Record<AssetKind, string> = {
  skill: "agent-sync.assets.kind.skill",
  mcp: "agent-sync.assets.kind.mcp",
  agent: "agent-sync.assets.kind.agent",
};

const STATE_KEYS: Record<AssetState, string> = {
  ready: "agent-sync.assets.state.ready",
  pending: "agent-sync.assets.state.pending",
  deleted: "agent-sync.assets.state.deleted",
  local_changes: "agent-sync.assets.state.localChanges",
};

const STATE_CLASSES: Record<AssetState, string> = {
  ready: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  pending: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  deleted: "border-destructive/40 bg-destructive/10 text-destructive",
  local_changes: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-400",
};

function assetKey(kind: AssetKind, id: string): string {
  return `${kind}:${id}`;
}

/** Builds the selection DTO the install and uninstall commands take. */
function buildSelection(assets: AssetSummary[]): InstalledSelection {
  const selection: InstalledSelection = { skills: [], mcp: [], agents: [] };

  for (const asset of assets) {
    if (asset.kind === "skill") selection.skills.push(asset.id);
    else if (asset.kind === "mcp") selection.mcp.push(asset.id);
    else selection.agents.push(asset.id);
  }

  return selection;
}

/** Unique file paths an install-map entry wrote, sorted for a stable preview. */
function filePaths(entries: InstallMapEntry[]): string[] {
  const paths = new Set<string>();

  for (const entry of entries) {
    for (const target of entry.targets) {
      for (const file of target.files) paths.add(file.path);
    }
  }

  return Array.from(paths).sort();
}

export function InstallPanel() {
  const { t } = useAppTranslation();
  const status = useAgentSyncStatus();
  const assets = useAgentSyncAssets();

  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [targets, setTargets] = useState<string[]>([]);
  const [savingTargets, setSavingTargets] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [outcome, setOutcome] = useState<InstallOutcome | null>(null);
  const [actionError, setActionError] = useState<AgentSyncActionError | null>(null);
  const [trustOpen, setTrustOpen] = useState(false);
  const [pendingTrust, setPendingTrust] = useState<TrustEntry | null>(null);
  const [uninstallKeys, setUninstallKeys] = useState<Set<string>>(() => new Set());
  const [uninstallTargets, setUninstallTargets] = useState<InstallMapEntry[]>([]);
  const [uninstallOpen, setUninstallOpen] = useState(false);
  const [scope, setScope] = useState<InstallScope>("global");
  const [projectId, setProjectId] = useState<string>("");
  const [plan, setPlan] = useState<InstallPlan | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState<AgentSyncActionError | null>(null);
  const [planErrorDetail, setPlanErrorDetail] = useState<string | null>(null);

  const savedTargets = status.data?.global.installTargets ?? null;
  useEffect(() => {
    if (savedTargets !== null) setTargets(savedTargets);
  }, [savedTargets]);

  const allAssets = useMemo(() => assets.data ?? [], [assets.data]);

  const selectedAssets = useMemo(
    () => allAssets.filter((asset) => selectedKeys.has(assetKey(asset.kind, asset.id))),
    [allAssets, selectedKeys]
  );

  const projects = useMemo(() => status.data?.global.projects ?? [], [status.data]);

  // Target availability comes from the engine's own plan, not a separate
  // client-side guess about supportedAgents.
  // The target list is the union of the selected assets' supportedAgents.
  // Agents outside it are not shown; agents inside it that another capability
  // rejects stay visible but greyed out.
  const displayAgents = useMemo(() => {
    if (plan === null) return AGENT_IDS;
    const supported = new Set(
      plan.targets.filter((target) => target.inSupportedAgents).map((target) => target.agent)
    );
    return AGENT_IDS.filter((agent) => supported.has(agent));
  }, [plan]);

  const unavailableAgents = useMemo(() => {
    if (plan === null) return [];
    return displayAgents.filter(
      (agent) => !plan.targets.some((target) => target.agent === agent && target.available)
    );
  }, [plan, displayAgents]);

  const unavailableReasons = useMemo(() => {
    const reasons: Partial<Record<string, string>> = {};
    if (plan === null) return reasons;
    for (const agent of unavailableAgents) {
      const unique = new Set(
        plan.targets
          .filter((target) => target.agent === agent && !target.available && target.reason)
          .map((target) => target.reason as string)
      );
      if (unique.size > 0) reasons[agent] = Array.from(unique).join("; ");
    }
    return reasons;
  }, [plan, unavailableAgents]);

  const assetTargets = useMemo(
    () =>
      selectedAssets.map((asset) => {
        const available = plan?.targets.filter(
          (target) =>
            target.assetType === asset.kind && target.assetId === asset.id && target.available
        );
        const effective =
          available === null || available === undefined
            ? []
            : targets.filter((agent) => available.some((target) => target.agent === agent));

        return { asset, effective };
      }),
    [selectedAssets, plan, targets]
  );

  const buildTarget = () => ({
    scope,
    projectId: scope === "project" ? projectId : null,
  });

  const planRequestKey = useMemo(
    () =>
      JSON.stringify({
        selection: selectedAssets.map((asset) => assetKey(asset.kind, asset.id)),
        // The engine plans with the saved target set.
        targets: savedTargets ?? [],
        scope,
        projectId: scope === "project" ? projectId : "",
      }),
    [selectedAssets, savedTargets, scope, projectId]
  );

  useEffect(() => {
    if (selectedAssets.length === 0 || (scope === "project" && projectId === "")) {
      setPlan(null);
      setPlanError(null);
      setPlanErrorDetail(null);
      setPlanLoading(false);
      return;
    }

    let disposed = false;
    setPlanLoading(true);
    setPlanError(null);
    setPlanErrorDetail(null);

    agentSyncInstallPlan({
      selection: buildSelection(selectedAssets),
      target: buildTarget(),
      trust: null,
    })
      .then((next) => {
        if (!disposed) setPlan(next);
      })
      .catch((cause: unknown) => {
        if (disposed) return;
        console.error("Failed to plan the agent-sync install:", cause);
        setPlan(null);
        setPlanError(isAgentSyncError(cause) ? cause.code : "unknown");
        setPlanErrorDetail(isAgentSyncError(cause) ? cause.message : null);
      })
      .finally(() => {
        if (!disposed) setPlanLoading(false);
      });

    return () => {
      disposed = true;
    };
    // `planRequestKey` captures the selected assets and the target.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planRequestKey]);

  const installMap = useMemo(() => status.data?.global.installMap ?? [], [status.data]);
  const installedEntries = installMap;
  const installStates = useMemo(() => status.data?.installStates ?? [], [status.data]);

  const previewPaths = useMemo(() => {
    const selected = installMap.filter((entry) =>
      selectedKeys.has(assetKey(entry.assetType, entry.assetId))
    );
    return filePaths(selected);
  }, [installMap, selectedKeys]);

  const selectedInstalledEntries = installedEntries.filter((entry) =>
    uninstallKeys.has(assetKey(entry.assetType, entry.assetId))
  );

  const installableCount = assetTargets.filter((entry) => entry.effective.length > 0).length;
  const targetReady = scope === "global" || projectId !== "";
  const canInstall =
    selectedAssets.length > 0 &&
    targets.length > 0 &&
    installableCount > 0 &&
    targetReady &&
    plan !== null &&
    !planLoading &&
    !installing &&
    !savingTargets &&
    !trustOpen;

  const reportError = (cause: unknown) => {
    console.error("Agent-sync install action failed:", cause);
    const code = isAgentSyncError(cause) ? cause.code : "unknown";
    setActionError(code);
    toast.error(t(agentSyncErrorKey(code)));
  };

  const refreshAll = () => {
    status.refresh();
    assets.refresh();
  };

  const toggleAsset = (asset: AssetSummary) => {
    const key = assetKey(asset.kind, asset.id);
    setSelectedKeys((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    setOutcome(null);
  };

  const handleToggleTarget = async (agent: string, checked: boolean) => {
    const next = checked ? [...targets, agent].sort() : targets.filter((entry) => entry !== agent);

    setTargets(next);
    setSavingTargets(true);
    setActionError(null);

    try {
      const saved = await agentSyncTargetsSet(next);
      setTargets(saved);
      status.refresh();
    } catch (cause: unknown) {
      reportError(cause);
      setTargets(savedTargets ?? []);
    } finally {
      setSavingTargets(false);
    }
  };

  const runInstall = async (trust: TrustEntry | null) => {
    if (selectedAssets.length === 0) return;

    setInstalling(true);
    setActionError(null);

    try {
      const result = await agentSyncInstall({
        selection: buildSelection(selectedAssets),
        target: buildTarget(),
        trust,
      });

      if (result.needsConfirm) {
        setPendingTrust(result.trust);
        setTrustOpen(true);
        return;
      }

      setOutcome(result);
      refreshAll();
    } catch (cause: unknown) {
      reportError(cause);
    } finally {
      setInstalling(false);
    }
  };

  const handleInstall = () => {
    if (selectedAssets.length === 0) return;
    void runInstall(null);
  };

  const confirmTrust = () => {
    const trust = pendingTrust;
    if (trust === null) return;
    setTrustOpen(false);
    setPendingTrust(null);
    void runInstall(trust);
  };

  const toggleUninstall = (entry: InstallMapEntry) => {
    const key = assetKey(entry.assetType, entry.assetId);
    setUninstallKeys((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const openUninstall = () => {
    setUninstallTargets(selectedInstalledEntries);
    setUninstallOpen(true);
  };

  const renderAssetRow = (asset: AssetSummary) => {
    const key = assetKey(asset.kind, asset.id);
    const selectable = asset.state === "ready";
    const checked = selectedKeys.has(key);

    return (
      <label
        key={key}
        className={cn(
          "border-border flex items-start gap-2 rounded-md border px-3 py-2 text-xs",
          selectable ? "hover:bg-accent/30 cursor-pointer" : "opacity-60",
          checked && "border-primary/40 bg-primary/5"
        )}
      >
        <input
          type="checkbox"
          className="accent-primary mt-0.5 size-4 shrink-0"
          checked={checked}
          disabled={!selectable || installing}
          onChange={() => toggleAsset(asset)}
        />
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-medium break-words">{asset.name || asset.id}</span>
            <Badge variant="outline" className={STATE_CLASSES[asset.state]}>
              {t(STATE_KEYS[asset.state])}
            </Badge>
          </span>
          <span className="text-muted-foreground block font-mono break-all">
            {asset.id} · {asset.version}
          </span>
          {asset.state === "pending" && (
            <span className="block text-amber-700 dark:text-amber-400">
              {t("agent-sync.assets.pendingHint")}
            </span>
          )}
          {asset.state === "deleted" && (
            <span className="text-muted-foreground block">
              {t("agent-sync.assets.deletedHint")}
            </span>
          )}
        </span>
      </label>
    );
  };

  const renderTargetsPreview = () => {
    if (assetTargets.length === 0) {
      return <p className="text-muted-foreground text-sm">{t("agent-sync.install.empty")}</p>;
    }

    return (
      <div className="flex flex-wrap gap-1.5">
        {assetTargets.map(({ asset, effective }) => (
          <span
            key={assetKey(asset.kind, asset.id)}
            className="border-border flex flex-wrap items-center gap-1.5 rounded-md border px-2 py-1 text-xs"
          >
            <Badge variant="outline">{t(KIND_KEYS[asset.kind])}</Badge>
            <span className="font-mono break-all">{asset.id}</span>
            {effective.length > 0 ? (
              <span className="text-muted-foreground break-all">{effective.join(", ")}</span>
            ) : (
              <span className="text-amber-700 dark:text-amber-400">
                {t("agent-sync.install.targetsHint")}
              </span>
            )}
          </span>
        ))}
      </div>
    );
  };

  const renderOutcome = () => {
    if (outcome === null) return null;

    return (
      <div className="border-border space-y-2 rounded-lg border px-3 py-2 text-sm">
        <h3 className="font-medium">{t("agent-sync.publish.outcome")}</h3>

        {outcome.installed.length > 0 && (
          <div className="space-y-2">
            {outcome.installed.map((entry) => {
              const paths = filePaths([entry]);

              return (
                <div key={assetKey(entry.assetType, entry.assetId)} className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Badge variant="outline">{t(KIND_KEYS[entry.assetType])}</Badge>
                    <span className="font-mono break-all">{entry.assetId}</span>
                    <span className="text-muted-foreground font-mono">{entry.version}</span>
                  </div>
                  {paths.length > 0 && (
                    <ul className="space-y-0.5">
                      {paths.map((path) => (
                        <li
                          key={path}
                          className="text-muted-foreground font-mono text-[11px] break-all select-text"
                        >
                          {path}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {outcome.warnings.length > 0 && (
          <div className="space-y-1">
            <h4 className="text-xs font-medium">{t("agent-sync.install.warnings")}</h4>
            <ul className="space-y-0.5 text-xs">
              {outcome.warnings.map((warning, index) => (
                <li key={`${warning}:${index}`} className="break-words">
                  {warning}
                </li>
              ))}
            </ul>
          </div>
        )}

        {outcome.blocked.length > 0 && (
          <div className="space-y-1">
            <h4 className="text-destructive text-xs font-medium">
              {t("agent-sync.install.blocked")}
            </h4>
            <ul className="space-y-0.5 text-xs">
              {outcome.blocked.map((file) => (
                <li key={file.path} className="break-all">
                  <span className="font-mono">{file.path}</span>
                  {file.reason && <span className="text-muted-foreground"> — {file.reason}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  };

  return (
    <section className="border-border bg-card shadow-soft space-y-4 rounded-lg border p-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">{t("agent-sync.install.title")}</h2>
        <Button variant="outline" size="sm" onClick={refreshAll} disabled={status.loading}>
          <RefreshCw className={status.loading ? "animate-spin" : undefined} />
          {t("agent-sync.common.refresh")}
        </Button>
      </header>

      {status.error !== null && (
        <div className="border-destructive/40 bg-destructive/5 text-destructive flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm">
          <AlertTriangle className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{t(agentSyncErrorKey(status.error))}</span>
          <Button variant="outline" size="sm" onClick={refreshAll} disabled={status.loading}>
            {t("agent-sync.common.retry")}
          </Button>
        </div>
      )}

      {status.loading && status.data === null && (
        <p className="text-muted-foreground text-sm">{t("agent-sync.loading")}</p>
      )}

      {status.data !== null && (
        <>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-medium">{t("agent-sync.assets.title")}</h3>
              {assets.data !== null && (
                <span className="text-muted-foreground text-xs tabular-nums">
                  {assets.data.length}
                </span>
              )}
            </div>

            {assets.loading && assets.data === null && (
              <p className="text-muted-foreground text-sm">{t("agent-sync.assets.loading")}</p>
            )}

            {assets.error !== null && (
              <p className="text-destructive text-xs">{t(agentSyncErrorKey(assets.error))}</p>
            )}

            {assets.data !== null && assets.data.length === 0 && (
              <p className="text-muted-foreground text-sm">{t("agent-sync.assets.empty")}</p>
            )}

            {assets.data !== null &&
              assets.data.length > 0 &&
              KIND_ORDER.map((kind) => {
                const group = assets.data?.filter((asset) => asset.kind === kind) ?? [];
                if (group.length === 0) return null;

                return (
                  <div key={kind} className="space-y-1.5">
                    <h4 className="text-xs font-medium">{t(KIND_KEYS[kind])}</h4>
                    <div className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-3">
                      {group.map(renderAssetRow)}
                    </div>
                  </div>
                );
              })}
          </div>

          <div className="space-y-1.5">
            <h3 className="text-sm font-medium">{t("agent-sync.install.selection")}</h3>
            {renderTargetsPreview()}
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1.5">
              <h3 className="text-sm font-medium">{t("agent-sync.install.scope")}</h3>
              <Select
                value={scope}
                onValueChange={(value) => {
                  setScope(value as InstallScope);
                  setOutcome(null);
                }}
                disabled={installing}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="global">{t("agent-sync.install.scopeGlobal")}</SelectItem>
                  <SelectItem value="project">{t("agent-sync.install.scopeProject")}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {scope === "project" && (
              <div className="space-y-1.5">
                <h3 className="text-sm font-medium">{t("agent-sync.install.project")}</h3>
                {projects.length === 0 ? (
                  <p className="text-muted-foreground text-xs">
                    {t("agent-sync.install.noProjects")}
                  </p>
                ) : (
                  <Select value={projectId} onValueChange={setProjectId} disabled={installing}>
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder={t("agent-sync.install.projectPlaceholder")} />
                    </SelectTrigger>
                    <SelectContent>
                      {projects.map((project) => (
                        <SelectItem key={project.id} value={project.id}>
                          {project.name || project.id} · {project.root}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            )}
          </div>

          <InstallTargets
            agents={displayAgents}
            selected={targets}
            unavailable={unavailableAgents}
            reasons={unavailableReasons}
            disabled={installing || savingTargets}
            onToggle={(agent, checked) => void handleToggleTarget(agent, checked)}
          />

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-medium">{t("agent-sync.install.plan")}</h3>
              {planLoading && (
                <span className="text-muted-foreground text-xs">
                  {t("agent-sync.install.planLoading")}
                </span>
              )}
              {planError !== null && (
                <span className="text-destructive text-xs">
                  {t(agentSyncErrorKey(planError))}
                  {planErrorDetail && (
                    <span className="text-muted-foreground"> — {planErrorDetail}</span>
                  )}
                </span>
              )}
            </div>

            {plan !== null && (
              <div className="border-border space-y-2 rounded-lg border px-3 py-2 text-xs">
                {plan.writes.length > 0 && (
                  <ul className="space-y-0.5">
                    {plan.writes.map((write) => (
                      <li key={`${write.agent}:${write.path}`} className="break-all">
                        <span className="font-mono">{write.agent}</span> ·{" "}
                        <span className="text-muted-foreground">{write.form}</span> ·{" "}
                        <span className="font-mono">{write.path}</span>
                        {write.projectId && (
                          <span className="text-muted-foreground"> ({write.projectId})</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}

                {plan.mcpWrites.length > 0 && (
                  <div className="space-y-1">
                    <h4 className="font-medium">{t("agent-sync.install.mcpPreview")}</h4>
                    <ul className="space-y-0.5">
                      {plan.mcpWrites.map((write) => (
                        <li key={`${write.agent}:${write.server}`} className="break-all">
                          <Badge variant="outline">{write.server}</Badge>{" "}
                          <span className="font-mono">{write.agent}</span> ·{" "}
                          <span className="text-muted-foreground">{write.action}</span> ·{" "}
                          <span className="font-mono">{write.path}</span>
                          {write.summary && (
                            <span className="text-muted-foreground"> · {write.summary}</span>
                          )}
                          {write.credentialWarning && (
                            <span className="block text-amber-700 dark:text-amber-400">
                              {t("agent-sync.install.mcpCredentialWarning")}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {plan.skipped.length > 0 && (
                  <div className="space-y-1">
                    <h4 className="font-medium">{t("agent-sync.install.planSkipped")}</h4>
                    <ul className="space-y-0.5">
                      {plan.skipped.map((reason, index) => (
                        <li key={`${reason}:${index}`} className="break-words">
                          {reason}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {plan.blocked.length > 0 && (
                  <div className="space-y-1">
                    <h4 className="text-destructive font-medium">
                      {t("agent-sync.install.planBlocked")}
                    </h4>
                    <ul className="space-y-0.5">
                      {plan.blocked.map((blocked, index) => (
                        <li key={`${blocked.path}:${index}`} className="break-words">
                          {blocked.reason}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {plan.warnings.length > 0 && (
                  <div className="space-y-1">
                    <h4 className="font-medium">{t("agent-sync.install.planWarnings")}</h4>
                    <ul className="space-y-0.5">
                      {plan.warnings.map((warning, index) => (
                        <li key={`${warning}:${index}`} className="break-words">
                          {warning}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>

          {previewPaths.length > 0 && (
            <div className="space-y-1">
              <h3 className="text-sm font-medium">{t("agent-sync.assets.files")}</h3>
              <ul className="space-y-0.5">
                {previewPaths.map((path) => (
                  <li
                    key={path}
                    className="text-muted-foreground font-mono text-xs break-all select-text"
                  >
                    {path}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={handleInstall}
              disabled={!canInstall}
              title={selectedAssets.length === 0 ? t("agent-sync.install.empty") : undefined}
            >
              <Download />
              {installing ? t("agent-sync.install.installing") : t("agent-sync.install.install")}
            </Button>
            {actionError !== null && (
              <span className="text-destructive text-xs">{t(agentSyncErrorKey(actionError))}</span>
            )}
          </div>

          {renderOutcome()}

          <div className="border-border space-y-2 border-t pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium">{t("agent-sync.install.uninstall")}</h3>
              <Button
                variant="destructive"
                size="sm"
                onClick={openUninstall}
                disabled={uninstallKeys.size === 0 || installing}
              >
                <Trash2 />
                {t("agent-sync.install.uninstall")}
              </Button>
            </div>

            {installedEntries.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t("agent-sync.assets.empty")}</p>
            ) : (
              <div className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-3">
                {installedEntries.map((entry) => {
                  const key = assetKey(entry.assetType, entry.assetId);
                  const checked = uninstallKeys.has(key);

                  return (
                    <label
                      key={key}
                      className={cn(
                        "border-border hover:bg-accent/30 flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-xs",
                        checked && "border-destructive/40 bg-destructive/5"
                      )}
                    >
                      <input
                        type="checkbox"
                        className="accent-primary size-4 shrink-0"
                        checked={checked}
                        disabled={installing}
                        onChange={() => toggleUninstall(entry)}
                      />
                      <Badge variant="outline">{t(KIND_KEYS[entry.assetType])}</Badge>
                      <span className="font-mono break-all">{entry.assetId}</span>
                      <span className="text-muted-foreground ml-auto font-mono">
                        {entry.version}
                      </span>
                      <span className="basis-full space-y-0.5">
                        {installStates
                          .filter(
                            (state) =>
                              state.assetType === entry.assetType && state.assetId === entry.assetId
                          )
                          .map((state) => (
                            <span
                              key={`${state.agent}:${state.scope}:${state.projectId}:${state.path}`}
                              className="block font-mono text-[11px] break-all"
                            >
                              <span className="text-muted-foreground">
                                {state.agent} · {state.scope}
                                {state.projectId ? ` · ${state.projectId}` : ""} · {state.form}
                              </span>{" "}
                              {state.path}{" "}
                              <Badge
                                variant="outline"
                                className={cn(
                                  state.status === "ok" &&
                                    "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
                                  state.status === "modified" &&
                                    "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400",
                                  state.status === "missing" &&
                                    "border-destructive/40 bg-destructive/10 text-destructive"
                                )}
                              >
                                {t(`agent-sync.install.verify.${state.status}`)}
                              </Badge>
                              {!targets.includes(state.agent) && (
                                <span className="text-amber-700 dark:text-amber-400">
                                  {" "}
                                  · {t("agent-sync.install.targetRemoved")}
                                </span>
                              )}
                            </span>
                          ))}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}

            <p className="text-muted-foreground text-xs">
              {t("agent-sync.install.deferredDeletion")}
            </p>
          </div>
        </>
      )}

      <Dialog
        open={trustOpen}
        onOpenChange={(open) => {
          if (open || installing) return;
          setTrustOpen(false);
          setPendingTrust(null);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("agent-sync.install.title")}</DialogTitle>
            <DialogDescription>{t("agent-sync.install.needsConfirm")}</DialogDescription>
          </DialogHeader>

          <dl className="grid gap-2 text-xs sm:grid-cols-2">
            <div className="min-w-0 space-y-0.5">
              <dt className="text-muted-foreground">{t("agent-sync.repo.remote")}</dt>
              <dd className="font-mono break-all">
                {pendingTrust === null || pendingTrust.remote === ""
                  ? t("agent-sync.repo.none")
                  : pendingTrust.remote}
              </dd>
            </div>
            <div className="min-w-0 space-y-0.5">
              <dt className="text-muted-foreground">{t("agent-sync.repo.head")}</dt>
              <dd className="font-mono break-all">
                {pendingTrust === null || pendingTrust.commit === ""
                  ? t("agent-sync.repo.none")
                  : pendingTrust.commit}
              </dd>
            </div>
          </dl>

          <div className="space-y-1">
            <h3 className="text-xs font-medium">{t("agent-sync.install.selection")}</h3>
            <ul className="space-y-0.5">
              {selectedAssets.map((asset) => (
                <li
                  key={assetKey(asset.kind, asset.id)}
                  className="flex flex-wrap items-center gap-2 text-xs"
                >
                  <Badge variant="outline">{t(KIND_KEYS[asset.kind])}</Badge>
                  <span className="font-mono break-all">{asset.id}</span>
                  <span className="text-muted-foreground font-mono">{asset.version}</span>
                </li>
              ))}
            </ul>
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setTrustOpen(false);
                setPendingTrust(null);
              }}
              disabled={installing}
            >
              {t("agent-sync.common.cancel")}
            </Button>
            <Button onClick={confirmTrust} disabled={installing || pendingTrust === null}>
              {installing ? t("agent-sync.install.installing") : t("agent-sync.install.install")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <UninstallDialog
        open={uninstallOpen}
        entries={uninstallTargets}
        onOpenChange={(open) => {
          setUninstallOpen(open);
          if (!open) {
            setUninstallTargets([]);
            setUninstallKeys(new Set<string>());
          }
        }}
        onFinished={refreshAll}
      />
    </section>
  );
}
