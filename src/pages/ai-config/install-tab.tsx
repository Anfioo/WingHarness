// The install tab: choose the assets, the scope and the target agents, review
// a readable preflight plan, then install. The asset selection lives in the
// page context, so switching tabs keeps it; other tabs navigate here through
// `openInstall(selection)`.
//
// The plan comes from the engine; the tab only groups it for display. A
// remote/commit that the trust record does not cover is confirmed here before
// the write runs.

import { CheckCircle2, Download, RefreshCw, ShieldCheck } from "lucide-react";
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
  ToneBadge,
} from "@/components/agent-sync/display";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { useAgentSyncPage } from "./context";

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

type TargetTag = "disabled" | "unsupported" | "supported";

type TargetAssetLine = {
  assetType: AssetKind;
  assetId: string;
  /** Engine text, untranslated. Only an unsupported asset carries one. */
  reason?: string;
};

type TargetChip = {
  tag: TargetTag;
  /** Fixed copy when this tag has no per-asset list. */
  summaryKey?: string;
  lines: TargetAssetLine[];
};

type TargetTagView = {
  chips: TargetChip[];
  selectable: boolean;
};

const TARGET_TAG_TONE: Record<TargetTag, "destructive" | "muted" | "emerald"> = {
  disabled: "destructive",
  unsupported: "muted",
  supported: "emerald",
};

const TARGET_TAG_KEY: Record<TargetTag, string> = {
  disabled: "agent-sync.install.targetDisabled",
  unsupported: "agent-sync.install.targetUnsupported",
  supported: "agent-sync.install.targetSupported",
};

const TARGET_TAG_ORDER: TargetTag[] = ["supported", "unsupported", "disabled"];

const TARGET_TAG_RANK: Record<TargetTag, number> = {
  supported: 2,
  unsupported: 1,
  disabled: 0,
};

function compareAssetLines(left: TargetAssetLine, right: TargetAssetLine): number {
  const byKind = KIND_ORDER.indexOf(left.assetType) - KIND_ORDER.indexOf(right.assetType);
  if (byKind !== 0) return byKind;
  return left.assetId.localeCompare(right.assetId);
}

/**
 * The engine prefixes every reason with `kind/id: `, but the popover already
 * prints that prefix itself. Drop the engine's copy so the line reads
 * `kind/id: reason` instead of `kind/id: kind/id: reason`.
 */
function engineReason(
  assetType: AssetKind,
  assetId: string,
  reason?: string | null
): string | undefined {
  const text = reason?.trim();
  if (!text) return undefined;
  const prefix = `${assetType}/${assetId}: `;
  const bare = text.startsWith(prefix) ? text.slice(prefix.length).trim() : text;
  return bare || undefined;
}

function fixedTag(key: string): TargetTagView {
  return {
    chips: [{ tag: "disabled", summaryKey: key, lines: [] }],
    selectable: false,
  };
}

/**
 * Tags under one target agent. The list always draws every agent.
 * No selection: one red tag, asking for an asset. No plan yet: one red tag,
 * still planning. A returned plan splits that agent's assets by outcome:
 * green when the asset can install, grey when it is supported but refused,
 * and red when the row sits outside supportedAgents. Grey keeps the engine
 * reason, untranslated. Red uses the fixed "not enabled" copy. `matchSelection`
 * is false while this plan belongs to another request, so the previous tags stay up.
 */
function targetTagView(
  agent: string,
  plan: InstallPlan | null,
  selectedKeys: Set<string>,
  hasSelection: boolean,
  matchSelection: boolean
): TargetTagView {
  if (!hasSelection) return fixedTag("agent-sync.install.targetSelectAssets");
  if (plan === null) return fixedTag("agent-sync.install.planLoading");

  const rows = plan.targets.filter((target) => {
    if (target.agent !== agent) return false;
    if (!matchSelection) return true;
    return selectedKeys.has(assetKey(target.assetType, target.assetId));
  });

  const byAsset = new Map<string, { tag: TargetTag; line: TargetAssetLine }>();
  for (const target of rows) {
    const key = assetKey(target.assetType, target.assetId);
    const reason = engineReason(target.assetType, target.assetId, target.reason);
    const next: { tag: TargetTag; line: TargetAssetLine } = target.available
      ? { tag: "supported", line: { assetType: target.assetType, assetId: target.assetId } }
      : target.inSupportedAgents
        ? {
            tag: "unsupported",
            line: { assetType: target.assetType, assetId: target.assetId, reason },
          }
        : { tag: "disabled", line: { assetType: target.assetType, assetId: target.assetId } };

    const existing = byAsset.get(key);
    if (!existing || TARGET_TAG_RANK[next.tag] > TARGET_TAG_RANK[existing.tag]) {
      byAsset.set(key, next);
      continue;
    }
    if (
      existing.tag === next.tag &&
      next.line.reason &&
      next.line.reason !== existing.line.reason
    ) {
      existing.line.reason = existing.line.reason
        ? `${existing.line.reason}; ${next.line.reason}`
        : next.line.reason;
    }
  }

  const chips: TargetChip[] = [];
  for (const tag of TARGET_TAG_ORDER) {
    const lines = Array.from(byAsset.values())
      .filter((entry) => entry.tag === tag)
      .map((entry) => entry.line)
      .sort(compareAssetLines);
    if (lines.length > 0) chips.push({ tag, lines });
  }

  if (chips.length === 0) return fixedTag("agent-sync.install.targetNotEnabled");
  return { chips, selectable: chips.some((chip) => chip.tag === "supported") };
}

export function InstallTab() {
  const { t } = useAppTranslation();
  const { status, assets, installSelection, setInstallSelection, installProjectId, refreshAll } =
    useAgentSyncPage();

  const [targets, setTargets] = useState<string[]>([]);
  const [savingTargets, setSavingTargets] = useState(false);
  const [scope, setScope] = useState<InstallScope>("global");
  const [projectId, setProjectId] = useState("");
  const [plan, setPlan] = useState<InstallPlan | null>(null);
  // Which request `plan` answers. A selection change still holds the previous
  // plan until this matches, so tags keep that result and every checkbox stays off.
  const [planKey, setPlanKey] = useState<string | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState<AgentSyncActionError | null>(null);
  const [planErrorDetail, setPlanErrorDetail] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [actionError, setActionError] = useState<AgentSyncActionError | null>(null);
  const [outcome, setOutcome] = useState<InstallOutcome | null>(null);
  const [pendingTrust, setPendingTrust] = useState<TrustEntry | null>(null);

  // A workspace can preselect the install target. This runs only when the id
  // changes, so a manual scope change afterwards is left alone; `null` (a
  // plain install) also leaves the current scope alone.
  useEffect(() => {
    if (installProjectId === null) return;
    setScope("project");
    setProjectId(installProjectId);
  }, [installProjectId]);

  const savedTargets = status.data?.global.installTargets ?? null;
  useEffect(() => {
    if (savedTargets !== null) setTargets(savedTargets);
  }, [savedTargets]);

  const projects = status.data?.global.projects ?? [];

  const allAssets = useMemo(() => assets.data ?? [], [assets.data]);
  const selectedKeys = useMemo(
    () => new Set(installSelection.map((asset) => assetKey(asset.kind, asset.id))),
    [installSelection]
  );
  const selectedAssets = useMemo(
    () => allAssets.filter((asset) => selectedKeys.has(assetKey(asset.kind, asset.id))),
    [allAssets, selectedKeys]
  );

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
  // False on the render that changes the selection, before the effect marks the
  // request in flight. Tags keep the previous plan and every checkbox stays off.
  const planCurrent = plan !== null && planKey === planRequestKey;

  const targetViews = useMemo(() => {
    const keys = new Set(selectedAssets.map((asset) => assetKey(asset.kind, asset.id)));
    return AGENT_IDS.map((agent) => ({
      agent,
      ...targetTagView(agent, plan, keys, selectedAssets.length > 0, planCurrent),
    }));
  }, [plan, planCurrent, selectedAssets]);

  useEffect(() => {
    if (selectedAssets.length === 0 || (scope === "project" && projectId === "")) {
      setPlan(null);
      setPlanKey(null);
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
        if (!disposed) {
          setPlan(next);
          setPlanKey(planRequestKey);
        }
      })
      .catch((cause: unknown) => {
        if (!disposed) {
          console.error("Failed to plan the agent-sync install:", cause);
          setPlan(null);
          setPlanKey(planRequestKey);
          setPlanError(isAgentSyncError(cause) ? cause.code : "unknown");
          setPlanErrorDetail(isAgentSyncError(cause) ? cause.message : null);
        }
      })
      .finally(() => {
        if (!disposed) setPlanLoading(false);
      });

    return () => {
      disposed = true;
    };
    // `planRequestKey` captures the selection, the targets and the scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planRequestKey]);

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
    planCurrent &&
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
    const key = assetKey(asset.kind, asset.id);
    setInstallSelection((previous) => {
      const exists = previous.some((entry) => assetKey(entry.kind, entry.id) === key);
      return exists
        ? previous.filter((entry) => assetKey(entry.kind, entry.id) !== key)
        : [...previous, asset];
    });
    setOutcome(null);
  };

  const clearSelection = () => {
    setInstallSelection([]);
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
        <div className="space-y-2 p-3">
          <div className="bg-muted/40 h-9 animate-pulse rounded-md" />
          <div className="bg-muted/40 h-9 animate-pulse rounded-md" />
          <div className="bg-muted/40 h-9 animate-pulse rounded-md" />
        </div>
      );
    }

    if (assets.error !== null) {
      return <p className="text-destructive p-3 text-sm">{t(agentSyncErrorKey(assets.error))}</p>;
    }

    if (allAssets.length === 0) {
      return <p className="text-muted-foreground p-3 text-sm">{t("agent-sync.assets.empty")}</p>;
    }

    return (
      <div className="border-border mx-3 my-2 overflow-hidden rounded-md border">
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

  const renderScope = () => (
    <div className="grid gap-2">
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
            <SelectItem value="project">{t("agent-sync.install.scopeProject")}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {scope === "project" && (
        <div className="space-y-1.5">
          <Label>{t("agent-sync.install.project")}</Label>
          {projects.length === 0 ? (
            <p className="text-muted-foreground text-xs">{t("agent-sync.install.noProjects")}</p>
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
  );

  const renderTargets = () => (
    <div className="space-y-2">
      <div className="space-y-0.5">
        <h3 className="text-sm font-medium">{t("agent-sync.install.targets")}</h3>
        <p className="text-muted-foreground text-xs">{t("agent-sync.install.targetsHint")}</p>
      </div>
      <div className="grid gap-2 md:grid-cols-2">
        {targetViews.map((view) => {
          const canToggle =
            view.selectable && planCurrent && !planLoading && !installing && !savingTargets;

          return (
            <div
              key={view.agent}
              className="border-border flex min-w-0 flex-col gap-1.5 rounded-md border px-2.5 py-2 text-xs"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Checkbox
                  className="shrink-0"
                  checked={targets.includes(view.agent)}
                  disabled={!canToggle}
                  onCheckedChange={(checked) => {
                    if (!canToggle) return;
                    void handleToggleTarget(view.agent, checked === true);
                  }}
                />
                <AgentChip agent={view.agent} className="border-0 bg-transparent p-0" />
              </div>
              <div className="flex flex-wrap gap-1 pl-6">
                {view.chips.map((chip) => (
                  <Popover key={chip.tag}>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        className="inline-flex shrink-0 cursor-pointer rounded-full border-0 bg-transparent p-0"
                      >
                        <ToneBadge tone={TARGET_TAG_TONE[chip.tag]}>
                          {t(TARGET_TAG_KEY[chip.tag])}
                        </ToneBadge>
                      </button>
                    </PopoverTrigger>
                    <PopoverContent
                      align="start"
                      className="w-max max-w-[min(24rem,calc(100vw-2rem))] p-3 text-left text-xs leading-relaxed break-words"
                      onOpenAutoFocus={(event) => event.preventDefault()}
                      onCloseAutoFocus={(event) => event.preventDefault()}
                    >
                      {chip.summaryKey ? (
                        t(chip.summaryKey)
                      ) : (
                        <ul className="max-h-64 space-y-1 overflow-y-auto">
                          {chip.lines.map((line) => {
                            const reason =
                              chip.tag === "disabled"
                                ? t("agent-sync.install.targetNotEnabled")
                                : line.reason;
                            return (
                              <li key={`${line.assetType}/${line.assetId}`} className="break-words">
                                <span className="font-medium">
                                  {line.assetType}/{line.assetId}
                                </span>
                                {reason ? (
                                  <span className="text-muted-foreground">: {reason}</span>
                                ) : null}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </PopoverContent>
                  </Popover>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );

  const renderPlan = () => {
    if (selectedAssets.length === 0) {
      return <p className="text-muted-foreground text-sm">{t("agent-sync.install.empty")}</p>;
    }

    if (scope === "project" && projectId === "") {
      return <p className="text-muted-foreground text-sm">{t("agent-sync.install.noProjects")}</p>;
    }

    if (planError !== null && planKey === planRequestKey && plan === null) {
      return (
        <p className="text-destructive text-sm">
          {t(agentSyncErrorKey(planError))}
          {planErrorDetail && <span className="text-muted-foreground"> — {planErrorDetail}</span>}
        </p>
      );
    }

    // A selection change still holds the previous plan until the new request
    // lands. Show planning instead of that plan's file list.
    if (!planCurrent || plan === null) {
      return <p className="text-muted-foreground text-sm">{t("agent-sync.install.planLoading")}</p>;
    }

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

        <div className="space-y-3 px-3 py-2">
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
    <div className="flex h-full min-h-0 flex-col gap-3">
      <section className="bg-card shadow-soft flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3">
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-sm font-semibold">{t("agent-sync.install.title")}</h2>
          <p className="text-muted-foreground text-xs">
            {showTrust
              ? t("agent-sync.install.trustTitle")
              : showOutcome
                ? t("agent-sync.install.outcome")
                : t("agent-sync.install.description")}
          </p>
        </div>
        {!showTrust && !showOutcome && (
          <span className="text-muted-foreground text-xs tabular-nums">
            {t("agent-sync.install.selectedCount", { count: selectedAssets.length })}
          </span>
        )}
      </section>

      {showTrust || showOutcome ? (
        <section className="bg-card shadow-soft min-h-0 flex-1 space-y-4 overflow-y-auto rounded-lg border px-4 py-4">
          {showTrust ? renderTrust() : renderOutcome()}
        </section>
      ) : (
        <div className="grid min-h-0 flex-1 grid-rows-2 gap-4 lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)] lg:grid-rows-1">
          <section className="bg-card shadow-soft flex min-h-0 flex-col overflow-hidden rounded-lg border">
            <header className="border-border flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2.5">
              <h3 className="text-sm font-semibold">{t("agent-sync.install.assets")}</h3>
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto">{renderAssetPicker()}</div>

            <div className="border-border shrink-0 border-t px-3 py-3">{renderScope()}</div>
          </section>

          <section className="bg-card shadow-soft flex min-h-0 flex-col overflow-hidden rounded-lg border">
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-3">
              {renderTargets()}
              {renderPlan()}
              {actionError !== null && (
                <p className="text-destructive text-xs">{t(agentSyncErrorKey(actionError))}</p>
              )}
            </div>
          </section>
        </div>
      )}

      <section className="bg-card shadow-soft flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-2.5">
        {showTrust ? (
          <>
            <span className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
              <ShieldCheck className="size-3.5 shrink-0" />
              <span className="truncate">{t("agent-sync.install.trustHint")}</span>
            </span>
            <div className="flex flex-wrap items-center gap-2">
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
            </div>
          </>
        ) : showOutcome ? (
          <>
            <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
              <CheckCircle2 className="size-3.5" />
              {t("agent-sync.install.outcomeHint")}
            </span>
            <Button
              onClick={() => {
                setOutcome(null);
                clearSelection();
              }}
            >
              {t("agent-sync.install.done")}
            </Button>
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
              <Button
                variant="outline"
                onClick={clearSelection}
                disabled={installing || selectedAssets.length === 0}
              >
                {t("agent-sync.install.clear")}
              </Button>
              <Button
                onClick={() => void runInstall(null)}
                disabled={!canInstall}
                title={selectedAssets.length === 0 ? t("agent-sync.install.empty") : undefined}
              >
                {installing ? <RefreshCw className="animate-spin" /> : <Download />}
                {installing ? t("agent-sync.install.installing") : t("agent-sync.install.install")}
              </Button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
