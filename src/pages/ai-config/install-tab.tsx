// The install tab: pick one agent and the source/target pair, then choose the
// source's assets, review the preflight plan and install.
//
// The asset selection lives in the page context so switching tabs keeps it; a
// workspace navigates here through `openInstall(selection, preset)`. The plan
// comes from the engine; the tab only groups it for display and reads the
// per-asset availability the engine already computed. A remote/commit that the
// trust record does not cover is confirmed here before the write runs.

import { ArrowLeft, CheckCircle2, Download, RefreshCw, ShieldCheck } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  agentSyncErrorKey,
  agentSyncInstall,
  agentSyncInstallPlan,
  agentSyncProjectAssets,
  isAgentSyncError,
  type AgentSyncActionError,
  type AssetKind,
  type AssetSummary,
  type InstallMapEntry,
  type InstallOutcome,
  type InstallPlan,
  type InstallScope,
  type InstallSourceRequest,
  type InstallTargetRequest,
  type InstallWrite,
  type InstalledSelection,
  type McpInstallWrite,
  type ProjectAssetSummary,
  type TargetAvailability,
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
  agentLabel,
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

/** The project asset list has no description; the picker renders one shape. */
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

function filePaths(entries: InstallMapEntry[]): string[] {
  const paths = new Set<string>();
  for (const entry of entries) {
    for (const target of entry.targets) {
      for (const file of target.files) paths.add(file.path);
    }
  }
  return Array.from(paths).sort();
}

/** A write that actually creates or updates a file. */
function isEffective(write: { action: string }): boolean {
  return write.action !== "noop";
}

/**
 * Groups the effective file writes by agent and then by target directory, so
 * the preflight shows what is actually created or updated.
 */
function writesByAgentDirectory(writes: InstallWrite[]): [string, [string, InstallWrite[]][]][] {
  const agents = new Map<string, Map<string, InstallWrite[]>>();
  for (const write of writes) {
    if (!isEffective(write)) continue;
    const directory = write.path.replace(/[\\/][^\\/]*$/, "");
    const directories = agents.get(write.agent) ?? new Map<string, InstallWrite[]>();
    const list = directories.get(directory) ?? [];
    list.push(write);
    directories.set(directory, list);
    agents.set(write.agent, directories);
  }
  return Array.from(agents.entries()).map(([agent, directories]) => [
    agent,
    Array.from(directories.entries()),
  ]);
}

/** Groups MCP writes by target agent. */
function mcpByAgent(writes: McpInstallWrite[]): [string, McpInstallWrite[]][] {
  const map = new Map<string, McpInstallWrite[]>();
  for (const write of writes) {
    if (!isEffective(write)) continue;
    const list = map.get(write.agent) ?? [];
    list.push(write);
    map.set(write.agent, list);
  }
  return Array.from(map.entries());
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

/** The engine's skipped line for one asset, without its `kind/id:` prefix. */
function skippedReason(plan: InstallPlan, asset: AssetSummary): string | undefined {
  const prefix = `${asset.kind}/${asset.id}: `;
  const line = plan.skipped.find((reason) => reason.startsWith(prefix));
  return line?.slice(prefix.length).trim() || undefined;
}

type AssetAvailability = {
  available: boolean;
  inSupportedAgents: boolean;
  /** Engine text, untranslated; only a rejected asset carries one. */
  reason: string | null;
  /** True while the availability plan has not answered for this request. */
  pending: boolean;
};

function unavailableReason(
  plan: InstallPlan | null,
  agent: string,
  asset: AssetSummary
): string | null {
  if (plan === null) return null;
  const target = plan.targets.find(
    (candidate) =>
      candidate.agent === agent &&
      candidate.assetType === asset.kind &&
      candidate.assetId === asset.id
  );
  if (target) return engineReason(asset.kind, asset.id, target.reason) ?? null;
  return skippedReason(plan, asset) ?? null;
}

function targetFor(
  plan: InstallPlan | null,
  agent: string,
  asset: AssetSummary
): TargetAvailability | null {
  if (plan === null) return null;
  return (
    plan.targets.find(
      (candidate) =>
        candidate.agent === agent &&
        candidate.assetType === asset.kind &&
        candidate.assetId === asset.id
    ) ?? null
  );
}

export function InstallTab() {
  const { t } = useAppTranslation();
  const {
    status,
    assets,
    installSelection,
    setInstallSelection,
    installSourceProjectId,
    installTargetProjectId,
    refreshAll,
  } = useAgentSyncPage();

  const [step, setStep] = useState<1 | 2>(1);
  const [agent, setAgent] = useState<string>(AGENT_IDS[0] ?? "claude-code");
  const [sourceScope, setSourceScope] = useState<InstallScope>("global");
  const [sourceProjectId, setSourceProjectId] = useState("");
  const [targetScope, setTargetScope] = useState<InstallScope>("global");
  const [targetProjectId, setTargetProjectId] = useState("");

  const [projectAssets, setProjectAssets] = useState<AssetSummary[] | null>(null);
  const [projectLoading, setProjectLoading] = useState(false);
  const [projectError, setProjectError] = useState<AgentSyncActionError | null>(null);
  const [projectErrorDetail, setProjectErrorDetail] = useState<string | null>(null);
  const [projectTicket, setProjectTicket] = useState(0);

  const [availability, setAvailability] = useState<{ plan: InstallPlan; key: string } | null>(null);
  const [availabilityError, setAvailabilityError] = useState<AgentSyncActionError | null>(null);
  const [plan, setPlan] = useState<InstallPlan | null>(null);
  const [planKey, setPlanKey] = useState<string | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState<AgentSyncActionError | null>(null);
  const [planErrorDetail, setPlanErrorDetail] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [actionError, setActionError] = useState<AgentSyncActionError | null>(null);
  const [outcome, setOutcome] = useState<InstallOutcome | null>(null);
  const [pendingTrust, setPendingTrust] = useState<TrustEntry | null>(null);

  const projects = status.data?.global.projects ?? [];

  // A workspace can preselect the source and/or target project. A change to
  // the preset is the only thing these effects follow; a manual choice
  // afterwards is left alone until the workspace navigates in again.
  useEffect(() => {
    setSourceScope(installSourceProjectId ? "project" : "global");
    setSourceProjectId(installSourceProjectId ?? "");
  }, [installSourceProjectId]);
  useEffect(() => {
    setTargetScope(installTargetProjectId ? "project" : "global");
    setTargetProjectId(installTargetProjectId ?? "");
  }, [installTargetProjectId]);

  // A different source means a different asset list; the previous selection
  // cannot be carried over. Target or agent changes keep it.
  const changeSourceScope = (value: InstallScope) => {
    setSourceScope(value);
    setSourceProjectId(value === "project" ? sourceProjectId : "");
    setInstallSelection([]);
    setOutcome(null);
  };
  const changeSourceProject = (value: string) => {
    setSourceProjectId(value);
    setInstallSelection([]);
    setOutcome(null);
  };
  const changeTargetScope = (value: InstallScope) => {
    setTargetScope(value);
    setTargetProjectId(value === "project" ? targetProjectId : "");
    setOutcome(null);
  };
  const changeTargetProject = (value: string) => {
    setTargetProjectId(value);
    setOutcome(null);
  };

  const sourceReady = sourceScope === "global" || sourceProjectId !== "";
  const targetReady = targetScope === "global" || targetProjectId !== "";

  const sourceRequest = useMemo<InstallSourceRequest>(
    () => ({
      scope: sourceScope,
      projectId: sourceScope === "project" ? sourceProjectId : null,
    }),
    [sourceProjectId, sourceScope]
  );
  const targetRequest = useMemo<InstallTargetRequest>(
    () => ({
      scope: targetScope,
      projectId: targetScope === "project" ? targetProjectId : null,
    }),
    [targetProjectId, targetScope]
  );

  // Load a project source's assets when step 2 needs them.
  useEffect(() => {
    if (step !== 2 || sourceScope !== "project" || sourceProjectId === "") {
      setProjectAssets(null);
      setProjectLoading(false);
      setProjectError(null);
      setProjectErrorDetail(null);
      return;
    }

    let disposed = false;
    setProjectLoading(true);
    setProjectError(null);
    setProjectErrorDetail(null);

    agentSyncProjectAssets(sourceProjectId)
      .then((next) => {
        if (!disposed) setProjectAssets(next.map(toSummary));
      })
      .catch((cause: unknown) => {
        if (disposed) return;
        console.error("Failed to load the project assets:", cause);
        setProjectAssets(null);
        setProjectError(isAgentSyncError(cause) ? cause.code : "unknown");
        setProjectErrorDetail(isAgentSyncError(cause) ? cause.message : null);
      })
      .finally(() => {
        if (!disposed) setProjectLoading(false);
      });

    return () => {
      disposed = true;
    };
  }, [projectTicket, sourceProjectId, sourceScope, step]);

  const sourceAssets = useMemo(
    () => (sourceScope === "global" ? (assets.data ?? []) : (projectAssets ?? [])),
    [assets.data, projectAssets, sourceScope]
  );
  const sourceLoading =
    sourceScope === "global" ? assets.loading && assets.data === null : projectLoading;
  const sourceError = sourceScope === "global" ? assets.error : projectError;
  const sourceErrorDetail = sourceScope === "global" ? null : projectErrorDetail;

  const selectedKeys = useMemo(
    () => new Set(installSelection.map((asset) => assetKey(asset.kind, asset.id))),
    [installSelection]
  );
  const selectedAssets = useMemo(
    () => sourceAssets.filter((asset) => selectedKeys.has(assetKey(asset.kind, asset.id))),
    [selectedKeys, sourceAssets]
  );

  // Availability is one plan over every source asset; the engine already
  // answers per (asset, agent). The preview plan below is the actual selection.
  const availabilityRequestKey = useMemo(() => {
    if (sourceAssets.length === 0) return null;
    return JSON.stringify({
      source: sourceRequest,
      target: targetRequest,
      agent,
      assets: sourceAssets.map((asset) => assetKey(asset.kind, asset.id)),
    });
  }, [agent, sourceAssets, sourceRequest, targetRequest]);

  const availabilityCurrent =
    availability !== null &&
    availabilityRequestKey !== null &&
    availability.key === availabilityRequestKey;

  useEffect(() => {
    if (step !== 2 || availabilityRequestKey === null || !sourceReady || !targetReady) {
      setAvailability(null);
      setAvailabilityError(null);
      return;
    }

    let disposed = false;
    setAvailabilityError(null);

    agentSyncInstallPlan({
      selection: buildSelection(sourceAssets),
      source: sourceRequest,
      target: targetRequest,
      agent,
      trust: null,
    })
      .then((next) => {
        if (!disposed) setAvailability({ plan: next, key: availabilityRequestKey });
      })
      .catch((cause: unknown) => {
        if (disposed) return;
        console.error("Failed to check the agent-sync availability:", cause);
        setAvailability(null);
        setAvailabilityError(isAgentSyncError(cause) ? cause.code : "unknown");
      });

    return () => {
      disposed = true;
    };
    // `availabilityRequestKey` captures the source, target, agent and assets.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availabilityRequestKey, sourceReady, step, targetReady]);

  const availabilityMap = useMemo(() => {
    const map = new Map<string, AssetAvailability>();
    for (const asset of sourceAssets) {
      const key = assetKey(asset.kind, asset.id);
      if (asset.state !== "ready") {
        map.set(key, {
          available: false,
          inSupportedAgents: true,
          reason: availabilityCurrent
            ? unavailableReason(availability?.plan ?? null, agent, asset)
            : null,
          pending: !availabilityCurrent,
        });
        continue;
      }
      if (!availabilityCurrent) {
        map.set(key, {
          available: false,
          inSupportedAgents: true,
          reason: null,
          pending: true,
        });
        continue;
      }
      const target = targetFor(availability?.plan ?? null, agent, asset);
      map.set(key, {
        available: target?.available ?? false,
        inSupportedAgents: target?.inSupportedAgents ?? true,
        reason: target?.available
          ? null
          : (unavailableReason(availability?.plan ?? null, agent, asset) ?? null),
        pending: false,
      });
    }
    return map;
  }, [agent, availability, availabilityCurrent, sourceAssets]);

  // A change of agent or target can make a checked asset unusable (scope,
  // supportedAgents, transport). Drop those from the selection once the new
  // availability answer lands instead of installing around a checked row.
  useEffect(() => {
    if (!availabilityCurrent) return;
    const available = new Set(
      sourceAssets
        .filter((asset) => availabilityMap.get(assetKey(asset.kind, asset.id))?.available)
        .map((asset) => assetKey(asset.kind, asset.id))
    );
    setInstallSelection((previous) => {
      const next = previous.filter((entry) => available.has(assetKey(entry.kind, entry.id)));
      return next.length === previous.length ? previous : next;
    });
  }, [availabilityCurrent, availabilityMap, setInstallSelection, sourceAssets]);

  const planRequestKey = useMemo(() => {
    if (selectedAssets.length === 0) return null;
    return JSON.stringify({
      selection: selectedAssets.map((asset) => assetKey(asset.kind, asset.id)),
      source: sourceRequest,
      target: targetRequest,
      agent,
    });
  }, [agent, selectedAssets, sourceRequest, targetRequest]);

  const planCurrent = plan !== null && planKey === planRequestKey;

  useEffect(() => {
    if (step !== 2 || planRequestKey === null || !sourceReady || !targetReady) {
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
      source: sourceRequest,
      target: targetRequest,
      agent,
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
    // `planRequestKey` captures the selection, the source, the target and the agent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planRequestKey]);

  const installableCount = selectedAssets.filter(
    (asset) => availabilityMap.get(assetKey(asset.kind, asset.id))?.available === true
  ).length;

  const canInstall =
    step === 2 &&
    selectedAssets.length > 0 &&
    sourceReady &&
    targetReady &&
    installableCount > 0 &&
    planCurrent &&
    availabilityCurrent &&
    !planLoading &&
    !installing &&
    pendingTrust === null;

  const canContinue = sourceReady && targetReady && agent !== "";

  // An asset already recorded in the ledger is being updated, not installed.
  const selectedInstalled = useMemo(
    () =>
      selectedAssets.some((asset) =>
        (status.data?.installStates ?? []).some(
          (state) => state.assetType === asset.kind && state.assetId === asset.id
        )
      ),
    [selectedAssets, status.data]
  );

  const effectiveWrites = useMemo(() => (plan?.writes ?? []).filter(isEffective), [plan]);
  const selectedFileCount = effectiveWrites.length;
  const selectedAgentCount = useMemo(
    () => new Set(effectiveWrites.map((write) => write.agent)).size,
    [effectiveWrites]
  );

  const reportError = (cause: unknown) => {
    console.error("Agent-sync install action failed:", cause);
    const code = isAgentSyncError(cause) ? cause.code : "unknown";
    setActionError(code);
    toast.error(t(agentSyncErrorKey(code)));
  };

  const toggleAsset = (asset: AssetSummary) => {
    const availability = availabilityMap.get(assetKey(asset.kind, asset.id));
    if (availability?.available !== true) return;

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

  const runInstall = async (trust: TrustEntry | null) => {
    if (selectedAssets.length === 0) return;

    setInstalling(true);
    setActionError(null);

    try {
      const result = await agentSyncInstall({
        selection: buildSelection(selectedAssets),
        source: sourceRequest,
        target: targetRequest,
        agent,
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

  const renderProjectSelect = (
    value: string,
    onChange: (value: string) => void,
    disabled: boolean
  ) => {
    if (projects.length === 0) {
      return <p className="text-muted-foreground text-xs">{t("agent-sync.install.noProjects")}</p>;
    }
    return (
      <Select value={value} onValueChange={onChange} disabled={disabled}>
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
    );
  };

  const renderStepOne = () => (
    <div className="grid gap-4 md:grid-cols-2">
      <div className="space-y-1.5">
        <Label>{t("agent-sync.install.agent")}</Label>
        <Select value={agent} onValueChange={setAgent} disabled={installing}>
          <SelectTrigger className="w-full">
            <SelectValue placeholder={t("agent-sync.install.agentPlaceholder")} />
          </SelectTrigger>
          <SelectContent>
            {AGENT_IDS.map((id) => (
              <SelectItem key={id} value={id}>
                {agentLabel(id)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-muted-foreground text-xs">{t("agent-sync.install.agentHint")}</p>
      </div>

      <div className="space-y-1.5">
        <Label>{t("agent-sync.install.source")}</Label>
        <Select
          value={sourceScope}
          onValueChange={(value) => changeSourceScope(value as InstallScope)}
          disabled={installing}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="global">{t("agent-sync.install.sourceGlobal")}</SelectItem>
            <SelectItem value="project">{t("agent-sync.install.sourceProject")}</SelectItem>
          </SelectContent>
        </Select>
        {sourceScope === "project" &&
          renderProjectSelect(sourceProjectId, changeSourceProject, installing)}
      </div>

      <div className="space-y-1.5">
        <Label>{t("agent-sync.install.target")}</Label>
        <Select
          value={targetScope}
          onValueChange={(value) => changeTargetScope(value as InstallScope)}
          disabled={installing}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="global">{t("agent-sync.install.targetGlobal")}</SelectItem>
            <SelectItem value="project">{t("agent-sync.install.targetProject")}</SelectItem>
          </SelectContent>
        </Select>
        {targetScope === "project" &&
          renderProjectSelect(targetProjectId, changeTargetProject, installing)}
      </div>
    </div>
  );

  const renderAssetPicker = () => {
    if (sourceLoading) {
      return (
        <div className="space-y-2 p-3">
          <div className="bg-muted/40 h-9 animate-pulse rounded-md" />
          <div className="bg-muted/40 h-9 animate-pulse rounded-md" />
          <div className="bg-muted/40 h-9 animate-pulse rounded-md" />
        </div>
      );
    }

    if (sourceError !== null) {
      return (
        <div className="space-y-2 p-3 text-sm">
          <p className="text-destructive">{t(agentSyncErrorKey(sourceError))}</p>
          {sourceScope === "project" && sourceError === "repo-not-initialized" && (
            <p className="text-muted-foreground text-xs">
              {t("agent-sync.install.sourceProjectMissing")}
            </p>
          )}
          {sourceErrorDetail && (
            <p className="text-muted-foreground font-mono text-xs break-all">{sourceErrorDetail}</p>
          )}
          {sourceScope === "project" && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setProjectTicket((value) => value + 1)}
            >
              {t("agent-sync.common.retry")}
            </Button>
          )}
        </div>
      );
    }

    if (availabilityError !== null) {
      return (
        <p className="text-destructive p-3 text-sm">{t(agentSyncErrorKey(availabilityError))}</p>
      );
    }

    if (sourceAssets.length === 0) {
      return (
        <p className="text-muted-foreground p-3 text-sm">
          {t("agent-sync.install.noSourceAssets")}
        </p>
      );
    }

    return (
      <div className="border-border mx-3 my-2 overflow-hidden rounded-md border">
        {KIND_ORDER.map((kind) => {
          const group = sourceAssets.filter((asset) => asset.kind === kind);
          if (group.length === 0) return null;

          return (
            <div key={kind}>
              <div className="bg-muted/40 text-muted-foreground px-3 py-1 text-[11px] font-medium tracking-wide uppercase">
                {t(KIND_KEYS[kind])}
              </div>
              {group.map((asset) => {
                const key = assetKey(asset.kind, asset.id);
                const availability = availabilityMap.get(key) ?? {
                  available: false,
                  inSupportedAgents: true,
                  reason: null,
                  pending: true,
                };
                const selectable = availability.available;
                const checked = selectedKeys.has(key);

                return (
                  <label
                    key={key}
                    className={cn(
                      "border-border hover:bg-accent/30 flex items-center gap-2 border-t px-3 py-1.5 text-xs",
                      selectable ? "cursor-pointer" : "cursor-not-allowed opacity-60"
                    )}
                  >
                    <Checkbox
                      checked={checked}
                      disabled={
                        !selectable || installing || !availabilityCurrent || availability.pending
                      }
                      onCheckedChange={() => toggleAsset(asset)}
                    />
                    <span className="min-w-0 flex-1 truncate">{asset.name || asset.id}</span>
                    <span className="text-muted-foreground hidden font-mono sm:inline">
                      {asset.version}
                    </span>
                    <StateBadge state={asset.state} />
                    {!selectable &&
                      (availability.pending ? (
                        <span className="text-muted-foreground text-[11px]">
                          {t("agent-sync.install.checkingAvailability")}
                        </span>
                      ) : (
                        <Popover>
                          <PopoverTrigger asChild>
                            <button
                              type="button"
                              className="inline-flex shrink-0 cursor-pointer rounded-full border-0 bg-transparent p-0"
                            >
                              <ToneBadge tone="muted">
                                {t("agent-sync.install.assetUnsupported")}
                              </ToneBadge>
                            </button>
                          </PopoverTrigger>
                          <PopoverContent
                            align="start"
                            className="w-max max-w-[min(24rem,calc(100vw-2rem))] p-3 text-left text-xs leading-relaxed break-words"
                            onOpenAutoFocus={(event) => event.preventDefault()}
                            onCloseAutoFocus={(event) => event.preventDefault()}
                          >
                            {availability.reason ?? t("agent-sync.install.assetUnsupportedGeneric")}
                          </PopoverContent>
                        </Popover>
                      ))}
                  </label>
                );
              })}
            </div>
          );
        })}
      </div>
    );
  };

  const renderPlan = () => {
    if (selectedAssets.length === 0) {
      return <p className="text-muted-foreground text-sm">{t("agent-sync.install.empty")}</p>;
    }

    if (availabilityError !== null) {
      return <p className="text-destructive text-sm">{t(agentSyncErrorKey(availabilityError))}</p>;
    }

    if (!targetReady || !sourceReady) {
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

    if (!planCurrent || plan === null) {
      return <p className="text-muted-foreground text-sm">{t("agent-sync.install.planLoading")}</p>;
    }

    return (
      <div className="border-border overflow-hidden rounded-md border text-xs">
        <div className="bg-muted/30 flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
          <span className="font-medium">
            {selectedInstalled ? t("agent-sync.install.planUpdate") : t("agent-sync.install.plan")}
          </span>
          <span className="text-muted-foreground tabular-nums">
            {t("agent-sync.install.planSummary", {
              files: selectedFileCount,
              agents: selectedAgentCount,
            })}
          </span>
        </div>

        <div className="space-y-3 px-3 py-2">
          {selectedFileCount === 0 &&
            mcpByAgent(plan.mcpWrites).length === 0 &&
            (plan.writes.length > 0 || plan.mcpWrites.length > 0 ? (
              <p className="text-muted-foreground">{t("agent-sync.install.planNoChanges")}</p>
            ) : (
              <p className="text-muted-foreground">{t("agent-sync.install.planEmpty")}</p>
            ))}

          {writesByAgentDirectory(plan.writes).map(([writeAgent, directories]) => (
            <div key={`files:${writeAgent}`} className="space-y-1">
              <div className="flex items-center gap-2">
                <AgentChip agent={writeAgent} />
                <span className="text-muted-foreground tabular-nums">
                  {t("agent-sync.install.planFileCount", {
                    count: directories.reduce<number>((total, entry) => total + entry[1].length, 0),
                  })}
                </span>
              </div>
              {directories.map(([directory, writes]) => (
                <div key={`${writeAgent}:${directory}`} className="space-y-0.5 pl-1">
                  <PathText path={directory} maxLength={72} />
                  <ul className="space-y-0.5 pl-1">
                    {writes.map((write) => (
                      <li
                        key={`${write.agent}:${write.assetId}:${write.path}`}
                        className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"
                      >
                        <span className="font-medium">{write.path.replace(/^.*[\\/]/, "")}</span>
                        <span className="text-muted-foreground">{write.assetId}</span>
                        <ToneBadge tone={write.action === "create" ? "emerald" : "sky"}>
                          {t(`agent-sync.install.action.${write.action}`, {
                            defaultValue: write.action,
                          })}
                        </ToneBadge>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ))}

          {mcpByAgent(plan.mcpWrites).map(([writeAgent, writes]) => (
            <div key={`mcp:${writeAgent}`} className="space-y-1">
              <div className="flex items-center gap-2">
                <AgentChip agent={writeAgent} />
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
                key={`${entry.assetType}:${entry.assetId}:${entry.sourceScope}:${entry.sourceProjectId}`}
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
                : step === 1
                  ? t("agent-sync.install.descriptionStepOne")
                  : t("agent-sync.install.descriptionStepTwo")}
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
      ) : step === 1 ? (
        <section className="bg-card shadow-soft min-h-0 flex-1 overflow-y-auto rounded-lg border px-4 py-4">
          {renderStepOne()}
        </section>
      ) : (
        <div className="grid min-h-0 flex-1 grid-rows-2 gap-4 lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)] lg:grid-rows-1">
          <section className="bg-card shadow-soft flex min-h-0 flex-col overflow-hidden rounded-lg border">
            <header className="border-border flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2.5">
              <h3 className="text-sm font-semibold">{t("agent-sync.install.assets")}</h3>
              <span className="text-muted-foreground text-xs">{agentLabel(agent)}</span>
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto">{renderAssetPicker()}</div>
          </section>

          <section className="bg-card shadow-soft flex min-h-0 flex-col overflow-hidden rounded-lg border">
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-3">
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
        ) : step === 1 ? (
          <>
            <span className="text-muted-foreground text-xs">
              {t("agent-sync.install.stepOneHint")}
            </span>
            <Button onClick={() => setStep(2)} disabled={!canContinue}>
              {t("agent-sync.install.next")}
            </Button>
          </>
        ) : (
          <>
            <span className="text-muted-foreground text-xs tabular-nums">
              {t("agent-sync.install.footerSelected", {
                count: selectedAssets.length,
                agent: agentLabel(agent),
              })}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" onClick={() => setStep(1)} disabled={installing}>
                <ArrowLeft />
                {t("agent-sync.install.back")}
              </Button>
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
                {installing
                  ? t("agent-sync.install.installing")
                  : selectedInstalled
                    ? t("agent-sync.install.update")
                    : t("agent-sync.install.install")}
              </Button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
