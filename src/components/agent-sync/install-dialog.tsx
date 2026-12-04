// The install dialog: choose the assets, the scope and the target agents,
// review a readable preflight plan, then install. It replaces the old inline
// install panel, which repeated the asset list a second time on the page.
//
// The plan comes from the engine; the dialog only groups it for display. A
// remote/commit that the trust record does not cover is confirmed inside this
// dialog before the write runs.

import { CheckCircle2, Download, RefreshCw, ShieldCheck } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  agentSyncErrorKey,
  agentSyncInstall,
  agentSyncInstallPlan,
  agentSyncTargetsSet,
  isAgentSyncError,
  type AgentSyncActionError,
  type AssetSummary,
  type InstallMapEntry,
  type InstallOutcome,
  type InstallPlan,
  type InstallScope,
  type InstallWrite,
  type InstalledSelection,
  type McpInstallWrite,
  type TrustEntry,
} from "@/commands";
import {
  AGENT_IDS,
  AgentChip,
  KIND_KEYS,
  KIND_ORDER,
  KindIcon,
  PathText,
  StateBadge,
} from "@/components/agent-sync/display";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncPage } from "@/pages/ai-config/context";
import { cn } from "@/lib/utils";

export type InstallDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Assets to preselect when the dialog opens. */
  initialSelection: AssetSummary[];
};

function assetKey(kind: AssetSummary["kind"], id: string): string {
  return `${kind}:${id}`;
}

function buildSelection(assets: AssetSummary[]): InstalledSelection {
  const selection: InstalledSelection = { skills: [], mcp: [], agents: [] };
  for (const asset of assets) {
    if (asset.kind === "skill") selection.skills.push(asset.id);
    else if (asset.kind === "mcp") selection.mcp.push(asset.id);
    else selection.agents.push(asset.id);
  }
  return selection;
}

function filePaths(entries: InstallMapEntry[]): string[] {
  const paths = new Set<string>();
  for (const entry of entries) {
    for (const target of entry.targets) {
      for (const file of target.files) paths.add(file.path);
    }
  }
  return Array.from(paths).sort();
}

/** Groups file writes by target agent, preserving the engine's order. */
function writesByAgent(writes: InstallWrite[]): [string, InstallWrite[]][] {
  const map = new Map<string, InstallWrite[]>();
  for (const write of writes) {
    const list = map.get(write.agent) ?? [];
    list.push(write);
    map.set(write.agent, list);
  }
  return Array.from(map.entries());
}

/** Groups MCP writes by target agent. */
function mcpByAgent(writes: McpInstallWrite[]): [string, McpInstallWrite[]][] {
  const map = new Map<string, McpInstallWrite[]>();
  for (const write of writes) {
    const list = map.get(write.agent) ?? [];
    list.push(write);
    map.set(write.agent, list);
  }
  return Array.from(map.entries());
}

export function InstallDialog({ open, onOpenChange, initialSelection }: InstallDialogProps) {
  const { t } = useAppTranslation();
  const { status, assets, refreshAll } = useAgentSyncPage();

  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [targets, setTargets] = useState<string[]>([]);
  const [savingTargets, setSavingTargets] = useState(false);
  const [scope, setScope] = useState<InstallScope>("global");
  const [projectId, setProjectId] = useState("");
  const [plan, setPlan] = useState<InstallPlan | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState<AgentSyncActionError | null>(null);
  const [planErrorDetail, setPlanErrorDetail] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [actionError, setActionError] = useState<AgentSyncActionError | null>(null);
  const [outcome, setOutcome] = useState<InstallOutcome | null>(null);
  const [pendingTrust, setPendingTrust] = useState<TrustEntry | null>(null);

  const initialRef = useRef(initialSelection);
  useEffect(() => {
    initialRef.current = initialSelection;
  }, [initialSelection]);

  // Reset only on the closed -> open transition, so a parent re-render while
  // the dialog is open does not drop the user's selection.
  useEffect(() => {
    if (!open) return;
    setSelectedKeys(new Set(initialRef.current.map((asset) => assetKey(asset.kind, asset.id))));
    setScope("global");
    setProjectId("");
    setPlan(null);
    setPlanLoading(false);
    setPlanError(null);
    setPlanErrorDetail(null);
    setInstalling(false);
    setSavingTargets(false);
    setActionError(null);
    setOutcome(null);
    setPendingTrust(null);
  }, [open]);

  const savedTargets = status.data?.global.installTargets ?? null;
  useEffect(() => {
    if (savedTargets !== null) setTargets(savedTargets);
  }, [savedTargets]);

  const projects = useMemo(() => status.data?.global.projects ?? [], [status.data]);
  const allAssets = useMemo(() => assets.data ?? [], [assets.data]);
  const selectedAssets = useMemo(
    () => allAssets.filter((asset) => selectedKeys.has(assetKey(asset.kind, asset.id))),
    [allAssets, selectedKeys]
  );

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
    if (!open || selectedAssets.length === 0 || (scope === "project" && projectId === "")) {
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
      target: { scope, projectId: scope === "project" ? projectId : null },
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
    // `planRequestKey` captures the selection, the targets and the scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planRequestKey, open]);

  const targetReady = scope === "global" || projectId !== "";
  const installableCount = selectedAssets.filter((asset) =>
    plan?.targets.some(
      (target) =>
        target.assetType === asset.kind &&
        target.assetId === asset.id &&
        target.available &&
        targets.includes(target.agent)
    )
  ).length;
  const canInstall =
    selectedAssets.length > 0 &&
    targets.length > 0 &&
    installableCount > 0 &&
    targetReady &&
    plan !== null &&
    !planLoading &&
    !installing &&
    !savingTargets &&
    pendingTrust === null;

  const selectedFileCount = plan?.writes.length ?? 0;
  const selectedAgentCount = useMemo(
    () => new Set((plan?.writes ?? []).map((write) => write.agent)).size,
    [plan]
  );

  const reportError = (cause: unknown) => {
    console.error("Agent-sync install action failed:", cause);
    const code = isAgentSyncError(cause) ? cause.code : "unknown";
    setActionError(code);
    toast.error(t(agentSyncErrorKey(code)));
  };

  const toggleAsset = (asset: AssetSummary) => {
    setSelectedKeys((previous) => {
      const next = new Set(previous);
      const key = assetKey(asset.kind, asset.id);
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
        target: { scope, projectId: scope === "project" ? projectId : null },
        trust,
      });

      if (result.needsConfirm) {
        setPendingTrust(result.trust);
        return;
      }

      setPendingTrust(null);
      setOutcome(result);
      refreshAll();
    } catch (cause: unknown) {
      reportError(cause);
    } finally {
      setInstalling(false);
    }
  };

  const renderAssetPicker = () => {
    if (assets.loading && assets.data === null) {
      return (
        <div className="space-y-2">
          <div className="bg-muted/40 h-9 animate-pulse rounded-md" />
          <div className="bg-muted/40 h-9 animate-pulse rounded-md" />
        </div>
      );
    }

    if (assets.error !== null) {
      return <p className="text-destructive text-sm">{t(agentSyncErrorKey(assets.error))}</p>;
    }

    if (allAssets.length === 0) {
      return <p className="text-muted-foreground text-sm">{t("agent-sync.assets.empty")}</p>;
    }

    return (
      <div className="border-border max-h-52 overflow-y-auto rounded-md border">
        {KIND_ORDER.map((kind) => {
          const group = allAssets.filter((asset) => asset.kind === kind);
          if (group.length === 0) return null;

          return (
            <div key={kind}>
              <div className="bg-muted/40 text-muted-foreground px-3 py-1 text-[11px] font-medium tracking-wide uppercase">
                {t(KIND_KEYS[kind])}
              </div>
              {group.map((asset) => {
                const selectable = asset.state === "ready";
                const checked = selectedKeys.has(assetKey(asset.kind, asset.id));

                return (
                  <label
                    key={assetKey(asset.kind, asset.id)}
                    className={cn(
                      "border-border hover:bg-accent/30 flex items-center gap-2 border-t px-3 py-1.5 text-xs",
                      selectable ? "cursor-pointer" : "cursor-not-allowed opacity-60"
                    )}
                  >
                    <Checkbox
                      checked={checked}
                      disabled={!selectable || installing}
                      onCheckedChange={() => toggleAsset(asset)}
                    />
                    <span className="min-w-0 flex-1 truncate">{asset.name || asset.id}</span>
                    <span className="text-muted-foreground hidden font-mono sm:inline">
                      {asset.version}
                    </span>
                    <StateBadge state={asset.state} />
                  </label>
                );
              })}
            </div>
          );
        })}
      </div>
    );
  };

  const renderTargets = () => (
    <div className="space-y-2">
      <div className="space-y-0.5">
        <h3 className="text-sm font-medium">{t("agent-sync.install.targets")}</h3>
        <p className="text-muted-foreground text-xs">{t("agent-sync.install.targetsHint")}</p>
      </div>
      <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
        {displayAgents.map((agent) => {
          const unavailable = unavailableAgents.includes(agent);
          return (
            <label
              key={agent}
              className={cn(
                "border-border flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-xs",
                unavailable ? "opacity-60" : "hover:bg-accent/30 cursor-pointer"
              )}
            >
              <Checkbox
                className="mt-0.5"
                checked={targets.includes(agent)}
                disabled={unavailable || installing || savingTargets}
                onCheckedChange={(checked) => void handleToggleTarget(agent, checked === true)}
              />
              <span className="min-w-0 space-y-0.5">
                <AgentChip agent={agent} className="border-0 bg-transparent p-0" />
                {unavailable && unavailableReasons[agent] && (
                  <span className="text-muted-foreground block text-[11px] leading-snug">
                    {unavailableReasons[agent]}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );

  const renderPlan = () => {
    if (selectedAssets.length === 0) {
      return <p className="text-muted-foreground text-sm">{t("agent-sync.install.empty")}</p>;
    }

    if (planLoading) {
      return <p className="text-muted-foreground text-sm">{t("agent-sync.install.planLoading")}</p>;
    }

    if (planError !== null) {
      return (
        <p className="text-destructive text-sm">
          {t(agentSyncErrorKey(planError))}
          {planErrorDetail && <span className="text-muted-foreground"> — {planErrorDetail}</span>}
        </p>
      );
    }

    if (scope === "project" && projectId === "") {
      return <p className="text-muted-foreground text-sm">{t("agent-sync.install.noProjects")}</p>;
    }

    if (plan === null) return null;

    return (
      <div className="border-border overflow-hidden rounded-md border text-xs">
        <div className="bg-muted/30 flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
          <span className="font-medium">{t("agent-sync.install.plan")}</span>
          <span className="text-muted-foreground tabular-nums">
            {t("agent-sync.install.planSummary", {
              files: selectedFileCount,
              agents: selectedAgentCount,
            })}
          </span>
        </div>

        <div className="max-h-64 space-y-3 overflow-y-auto px-3 py-2">
          {plan.writes.length === 0 && plan.mcpWrites.length === 0 && (
            <p className="text-muted-foreground">{t("agent-sync.install.planEmpty")}</p>
          )}

          {writesByAgent(plan.writes).map(([agent, writes]) => (
            <div key={`files:${agent}`} className="space-y-1">
              <div className="flex items-center gap-2">
                <AgentChip agent={agent} />
                <span className="text-muted-foreground tabular-nums">
                  {t("agent-sync.install.planFileCount", { count: writes.length })}
                </span>
              </div>
              <ul className="space-y-0.5 pl-1">
                {writes.map((write) => (
                  <li
                    key={`${write.agent}:${write.assetId}:${write.path}`}
                    className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"
                  >
                    <span className="max-w-40 truncate font-medium">{write.assetId}</span>
                    <PathText path={write.path} maxLength={56} />
                  </li>
                ))}
              </ul>
            </div>
          ))}

          {mcpByAgent(plan.mcpWrites).map(([agent, writes]) => (
            <div key={`mcp:${agent}`} className="space-y-1">
              <div className="flex items-center gap-2">
                <AgentChip agent={agent} />
                <span className="text-muted-foreground">{t("agent-sync.install.mcpPreview")}</span>
              </div>
              <ul className="space-y-1 pl-1">
                {writes.map((write) => (
                  <li key={`${write.agent}:${write.server}`} className="space-y-0.5">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-medium">{write.server}</span>
                      <span className="text-muted-foreground">
                        {t(`agent-sync.install.action.${write.action}`, {
                          defaultValue: write.action,
                        })}
                      </span>
                      <PathText path={write.path} maxLength={56} />
                    </div>
                    {write.summary && (
                      <p className="text-muted-foreground break-all">{write.summary}</p>
                    )}
                    {write.credentialWarning && (
                      <p className="text-amber-700 dark:text-amber-400">
                        {t("agent-sync.install.mcpCredentialWarning")}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}

          {plan.blocked.length > 0 && (
            <details open className="text-destructive">
              <summary className="cursor-pointer font-medium">
                {t("agent-sync.install.planBlocked")} ({plan.blocked.length})
              </summary>
              <ul className="mt-1 space-y-0.5 pl-1">
                {plan.blocked.map((blocked, index) => (
                  <li key={`${blocked.path}:${index}`} className="break-words">
                    {blocked.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {plan.skipped.length > 0 && (
            <details className="text-muted-foreground">
              <summary className="cursor-pointer font-medium">
                {t("agent-sync.install.planSkipped")} ({plan.skipped.length})
              </summary>
              <ul className="mt-1 space-y-0.5 pl-1">
                {plan.skipped.map((reason, index) => (
                  <li key={`${reason}:${index}`} className="break-words">
                    {reason}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {plan.warnings.length > 0 && (
            <details className="text-amber-700 dark:text-amber-400">
              <summary className="cursor-pointer font-medium">
                {t("agent-sync.install.planWarnings")} ({plan.warnings.length})
              </summary>
              <ul className="mt-1 space-y-0.5 pl-1">
                {plan.warnings.map((warning, index) => (
                  <li key={`${warning}:${index}`} className="break-words">
                    {warning}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </div>
    );
  };

  const renderOutcome = () => {
    if (outcome === null) return null;
    const paths = filePaths(outcome.installed);

    return (
      <div className="space-y-4">
        <div className="flex items-start gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/5 px-3 py-2">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <div className="space-y-0.5">
            <p className="text-sm font-medium">{t("agent-sync.install.outcome")}</p>
            <p className="text-muted-foreground text-xs">
              {t("agent-sync.install.outcomeSummary", {
                assets: outcome.installed.length,
                files: paths.length,
              })}
            </p>
          </div>
        </div>

        {outcome.installed.length > 0 && (
          <ul className="border-border divide-border divide-y rounded-md border text-xs">
            {outcome.installed.map((entry) => (
              <li
                key={assetKey(entry.assetType, entry.assetId)}
                className="flex flex-wrap items-center gap-2 px-3 py-2"
              >
                <KindIcon kind={entry.assetType} className="size-6" />
                <span className="min-w-0 flex-1 truncate font-medium">{entry.assetId}</span>
                <span className="text-muted-foreground font-mono">{entry.version}</span>
                <span className="text-muted-foreground tabular-nums">
                  {t("agent-sync.install.outcomeTargets", { count: entry.targets.length })}
                </span>
              </li>
            ))}
          </ul>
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
          <div className="text-destructive space-y-1">
            <h4 className="text-xs font-medium">{t("agent-sync.install.blocked")}</h4>
            <ul className="space-y-0.5 text-xs">
              {outcome.blocked.map((file) => (
                <li key={file.path} className="flex flex-wrap items-baseline gap-1">
                  <PathText path={file.path} maxLength={64} className="text-destructive" />
                  {file.reason && <span className="text-muted-foreground">— {file.reason}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}

        {paths.length > 0 && (
          <details className="text-xs">
            <summary className="text-muted-foreground cursor-pointer font-medium">
              {t("agent-sync.assets.files")} ({paths.length})
            </summary>
            <ul className="mt-1 space-y-0.5">
              {paths.map((path) => (
                <li key={path}>
                  <PathText path={path} maxLength={72} copyable />
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    );
  };

  const renderTrust = () => {
    if (pendingTrust === null) return null;

    return (
      <div className="space-y-4">
        <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="space-y-0.5">
            <p className="text-sm font-medium">{t("agent-sync.install.trustTitle")}</p>
            <p className="text-muted-foreground text-xs">{t("agent-sync.install.trustHint")}</p>
          </div>
        </div>

        <dl className="grid gap-2 text-xs sm:grid-cols-2">
          <div className="min-w-0 space-y-0.5">
            <dt className="text-muted-foreground">{t("agent-sync.repo.remote")}</dt>
            <dd className="font-mono break-all">
              {pendingTrust.remote || t("agent-sync.repo.none")}
            </dd>
          </div>
          <div className="min-w-0 space-y-0.5">
            <dt className="text-muted-foreground">{t("agent-sync.repo.head")}</dt>
            <dd className="font-mono break-all">
              {pendingTrust.commit || t("agent-sync.repo.none")}
            </dd>
          </div>
        </dl>

        <ul className="border-border divide-border divide-y rounded-md border text-xs">
          {selectedAssets.map((asset) => (
            <li
              key={assetKey(asset.kind, asset.id)}
              className="flex flex-wrap items-center gap-2 px-3 py-2"
            >
              <KindIcon kind={asset.kind} className="size-6" />
              <span className="min-w-0 flex-1 truncate font-medium">{asset.name || asset.id}</span>
              <span className="text-muted-foreground font-mono">{asset.version}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  };

  const showOutcome = outcome !== null;
  const showTrust = pendingTrust !== null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl">
        <DialogHeader className="border-border shrink-0 border-b px-6 py-4">
          <DialogTitle>{t("agent-sync.install.title")}</DialogTitle>
          <DialogDescription>
            {showTrust
              ? t("agent-sync.install.trustHint")
              : showOutcome
                ? t("agent-sync.install.outcome")
                : t("agent-sync.install.description")}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-4">
          {showTrust ? (
            renderTrust()
          ) : showOutcome ? (
            renderOutcome()
          ) : (
            <>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-medium">{t("agent-sync.install.assets")}</h3>
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {t("agent-sync.install.selectedCount", { count: selectedAssets.length })}
                  </span>
                </div>
                {renderAssetPicker()}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>{t("agent-sync.install.scope")}</Label>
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
                      <SelectItem value="project">
                        {t("agent-sync.install.scopeProject")}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {scope === "project" && (
                  <div className="space-y-1.5">
                    <Label>{t("agent-sync.install.project")}</Label>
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

              {renderTargets()}

              {renderPlan()}

              {actionError !== null && (
                <p className="text-destructive text-xs">{t(agentSyncErrorKey(actionError))}</p>
              )}
            </>
          )}
        </div>

        <DialogFooter className="border-border shrink-0 border-t px-6 py-3 sm:justify-between">
          {showTrust ? (
            <>
              <Button variant="outline" onClick={() => setPendingTrust(null)} disabled={installing}>
                {t("agent-sync.common.cancel")}
              </Button>
              <Button
                onClick={() => pendingTrust !== null && void runInstall(pendingTrust)}
                disabled={installing}
              >
                {installing ? <RefreshCw className="animate-spin" /> : <ShieldCheck />}
                {installing
                  ? t("agent-sync.install.installing")
                  : t("agent-sync.install.trustConfirm")}
              </Button>
            </>
          ) : showOutcome ? (
            <>
              <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
                <CheckCircle2 className="size-3.5" />
                {t("agent-sync.install.outcomeHint")}
              </span>
              <Button onClick={() => onOpenChange(false)}>{t("agent-sync.install.done")}</Button>
            </>
          ) : (
            <>
              <span className="text-muted-foreground text-xs tabular-nums">
                {t("agent-sync.install.footerSummary", {
                  assets: selectedAssets.length,
                  agents: targets.length,
                })}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {savingTargets && (
                  <span className="text-muted-foreground flex items-center gap-1 text-xs">
                    <RefreshCw className="size-3 animate-spin" />
                    {t("agent-sync.install.savingTargets")}
                  </span>
                )}
                <Button variant="outline" onClick={() => onOpenChange(false)} disabled={installing}>
                  {t("agent-sync.common.cancel")}
                </Button>
                <Button
                  onClick={() => void runInstall(null)}
                  disabled={!canInstall}
                  title={selectedAssets.length === 0 ? t("agent-sync.install.empty") : undefined}
                >
                  {installing ? <RefreshCw className="animate-spin" /> : <Download />}
                  {installing
                    ? t("agent-sync.install.installing")
                    : t("agent-sync.install.install")}
                </Button>
              </div>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
