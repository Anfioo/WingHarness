// The install tab: three steps over one card layout — pick one agent and the
// source/target pair, choose the source's assets, review the preflight plan and
// install. The stepper keeps the furthest step opened for the current source,
// so a step already reached can be opened again; a step not yet reached cannot
// be skipped.
//
// The asset selection lives in the page context so switching tabs keeps it; a
// workspace navigates here through `openInstall(selection, preset)`. The plan
// comes from the engine; the tab only groups it for display and reads the
// per-asset availability the engine already computed. A remote/commit that the
// trust record does not cover is confirmed here before the write runs.

import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Download,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  GitFork,
  GitMerge,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  agentSyncErrorKey,
  agentSyncInit,
  agentSyncInstall,
  agentSyncInstallPlan,
  agentSyncProjectAssets,
  agentSyncProjectStoreStatus,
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
  type MergeOutcome,
  type ProjectAssetSummary,
  type ProjectRecord,
  type ProjectStoreStatus,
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
import { Input } from "@/components/ui/input";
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
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { useAgentSyncPage } from "./context";

type Step = 1 | 2 | 3;

const STEP_KEYS: Record<Step, string> = {
  1: "agent-sync.install.steps.setup",
  2: "agent-sync.install.steps.assets",
  3: "agent-sync.install.steps.preflight",
};

const STEP_DESCRIPTION_KEYS: Record<Step, string> = {
  1: "agent-sync.install.descriptionStepOne",
  2: "agent-sync.install.descriptionStepTwo",
  3: "agent-sync.install.descriptionStepThree",
};

/** The picker needs the project's supportedAgents; the global list has none. */
type PickerAsset = AssetSummary & { supportedAgents?: string[] };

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
function toSummary(asset: ProjectAssetSummary): PickerAsset {
  return {
    kind: asset.kind,
    id: asset.id,
    name: asset.name,
    version: asset.version,
    state: asset.state,
    description: "",
    supportedAgents: asset.supportedAgents,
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
 * Groups the planned file writes by agent and then by target directory. Noop
 * writes stay in the list, muted, so the preflight shows every planned action.
 */
function writesByAgentDirectory(writes: InstallWrite[]): [string, [string, InstallWrite[]][]][] {
  const agents = new Map<string, Map<string, InstallWrite[]>>();
  for (const write of writes) {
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
    const list = map.get(write.agent) ?? [];
    list.push(write);
    map.set(write.agent, list);
  }
  return Array.from(map.entries());
}

/**
 * The engine prefixes every reason with `kind/id: `, but the row already shows
 * the id. Drop the engine's copy so the line reads `reason` instead of
 * `kind/id: reason`.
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

type ProjectStoreState = {
  status: ProjectStoreStatus | null;
  loading: boolean;
  error: AgentSyncActionError | null;
};

/**
 * The store status of one project, for the source/target card. `revision` is
 * the page status object: a refresh (after an install) reloads the card.
 */
function useProjectStoreStatus(projectId: string | null, revision: unknown): ProjectStoreState {
  const [state, setState] = useState<ProjectStoreState>({
    status: null,
    loading: false,
    error: null,
  });

  useEffect(() => {
    if (projectId === null || projectId === "") {
      setState({ status: null, loading: false, error: null });
      return;
    }

    let disposed = false;
    setState({ status: null, loading: true, error: null });

    agentSyncProjectStoreStatus(projectId)
      .then((next) => {
        if (!disposed) setState({ status: next, loading: false, error: null });
      })
      .catch((cause: unknown) => {
        if (disposed) return;
        console.error("Failed to load the project store status:", cause);
        setState({
          status: null,
          loading: false,
          error: isAgentSyncError(cause) ? cause.code : "unknown",
        });
      });

    return () => {
      disposed = true;
    };
    // `revision` is the page status identity; it only forces a reload.
  }, [projectId, revision]);

  return state;
}

/** One selectable card: a radio header plus its detail body. */
function OptionCard({
  selected,
  disabled,
  icon: Icon,
  title,
  hint,
  onSelect,
  children,
}: {
  selected: boolean;
  disabled: boolean;
  icon: typeof FolderGit2;
  title: string;
  hint?: string;
  onSelect: () => void;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-2 rounded-lg border p-3 transition-colors",
        selected ? "border-primary/50 bg-primary/5" : "border-border",
        disabled && "opacity-60"
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        disabled={disabled}
        aria-pressed={selected}
        className={cn(
          "flex min-w-0 items-center gap-2 text-left",
          disabled ? "cursor-not-allowed" : "cursor-pointer"
        )}
      >
        <span
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-md",
            selected ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"
          )}
        >
          <Icon className="size-4" />
        </span>
        <span className="min-w-0 flex-1 text-sm font-medium">{title}</span>
        <span
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded-full border",
            selected ? "border-primary bg-primary text-primary-foreground" : "border-border"
          )}
        >
          {selected && <Check className="size-3" />}
        </span>
      </button>
      {hint && !selected && <p className="text-muted-foreground text-xs">{hint}</p>}
      {selected && children && <div className="min-w-0 space-y-1.5">{children}</div>}
    </div>
  );
}

/** Path, branch, HEAD and clean state of one store, or its missing prompt. */
function StoreFacts({
  loading,
  path,
  branch,
  head,
  clean,
  missing,
  compact,
}: {
  loading: boolean;
  path?: string;
  branch?: string;
  head?: string | null;
  clean?: boolean;
  missing?: string;
  compact?: boolean;
}) {
  const { t } = useAppTranslation();

  if (loading) {
    return (
      <div className="space-y-1.5">
        <Skeleton className="h-3 w-3/4" />
        <Skeleton className="h-3 w-1/2" />
      </div>
    );
  }

  if (missing) {
    return <p className="text-muted-foreground text-xs">{missing}</p>;
  }

  if (!path) return null;

  return (
    <div className="space-y-1">
      <PathText path={path} maxLength={compact ? 40 : 64} />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span className="text-muted-foreground inline-flex min-w-0 items-center gap-1">
          <GitBranch className="size-3.5 shrink-0" />
          <span className="max-w-40 truncate font-mono" title={branch || undefined}>
            {branch || "—"}
          </span>
        </span>
        <span className="text-muted-foreground inline-flex items-center gap-1">
          <GitCommitHorizontal className="size-3.5 shrink-0" />
          <span className="font-mono">{head ? head.slice(0, 8) : "—"}</span>
        </span>
        {clean !== undefined && (
          <ToneBadge tone={clean ? "emerald" : "amber"}>
            {clean ? t("agent-sync.repo.clean") : t("agent-sync.repo.dirty")}
          </ToneBadge>
        )}
      </div>
    </div>
  );
}

/** The project dropdown; a project without a root is listed but not usable. */
function ProjectPicker({
  id,
  label,
  value,
  onChange,
  projects,
  disabled,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  projects: ProjectRecord[];
  disabled: boolean;
}) {
  const { t } = useAppTranslation();
  const selected = projects.find((project) => project.id === value);

  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id} className="text-muted-foreground text-xs">
        {label}
      </Label>
      {projects.length === 0 ? (
        <p className="text-muted-foreground text-xs">{t("agent-sync.install.noProjects")}</p>
      ) : (
        <Select value={value} onValueChange={onChange} disabled={disabled}>
          <SelectTrigger
            id={id}
            size="sm"
            className="w-full min-w-0 text-xs"
            title={selected && `${selected.name || selected.id} · ${selected.root}`}
          >
            <SelectValue placeholder={t("agent-sync.install.projectPlaceholder")}>
              {selected && <span className="truncate">{selected.name || selected.id}</span>}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {projects.map((project) => {
                const unbound = project.root.trim() === "";
                return (
                  <SelectItem key={project.id} value={project.id} disabled={unbound}>
                    <span className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="min-w-0 break-words whitespace-normal">
                        {project.name || project.id}
                      </span>
                      {unbound ? (
                        <span className="text-muted-foreground shrink-0 text-[11px]">
                          {t("agent-sync.install.unbound")}
                        </span>
                      ) : (
                        <span className="text-muted-foreground min-w-0 font-mono text-[11px] break-all">
                          {project.root}
                        </span>
                      )}
                    </span>
                  </SelectItem>
                );
              })}
            </SelectGroup>
          </SelectContent>
        </Select>
      )}
    </div>
  );
}

export function InstallTab() {
  const { t } = useAppTranslation();
  const {
    status,
    assets,
    builtinSource,
    installSelection,
    setInstallSelection,
    installSourceProjectId,
    installTargetProjectId,
    refreshAll,
  } = useAgentSyncPage();

  const [step, setStep] = useState<Step>(1);
  // The furthest step opened for the current source. Going back does not close
  // a later step; Next is what opens one.
  const [reached, setReached] = useState<Step>(1);
  const stepHeadingRef = useRef<HTMLHeadingElement>(null);
  const stepFocusReadyRef = useRef(false);
  const [agent, setAgent] = useState<string>(AGENT_IDS[0] ?? "claude-code");
  const [sourceScope, setSourceScope] = useState<InstallScope>("global");
  const [sourceProjectId, setSourceProjectId] = useState("");
  const [targetScope, setTargetScope] = useState<InstallScope>("global");
  const [targetProjectId, setTargetProjectId] = useState("");
  const [query, setQuery] = useState("");

  const [projectAssets, setProjectAssets] = useState<PickerAsset[] | null>(null);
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
  const repo = status.data?.repo ?? null;
  const statusData = status.data;

  const projectById = (id: string): ProjectRecord | null =>
    projects.find((project) => project.id === id) ?? null;
  const projectName = (id: string): string => projectById(id)?.name || id;
  const projectBound = (id: string): boolean => (projectById(id)?.root.trim() ?? "") !== "";

  const sourceStore = useProjectStoreStatus(
    sourceScope === "project" && sourceProjectId !== "" ? sourceProjectId : null,
    statusData
  );
  const targetStore = useProjectStoreStatus(
    targetScope === "project" && targetProjectId !== "" ? targetProjectId : null,
    statusData
  );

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

  // Entering the built-in flow seeds the main store when needed, then loads
  // its assets and preselects the built-in MCP Hub asset so the user only has
  // to choose where to install it.
  const [builtinSeeding, setBuiltinSeeding] = useState(false);
  const [builtinSeedError, setBuiltinSeedError] = useState<AgentSyncActionError | null>(null);

  useEffect(() => {
    if (!builtinSource) return;
    let disposed = false;
    setBuiltinSeeding(true);
    setBuiltinSeedError(null);
    agentSyncInit(null)
      .then(() => {
        if (disposed) return;
        assets.refresh();
        status.refresh();
      })
      .catch((cause: unknown) => {
        if (disposed) return;
        console.error("Failed to seed the built-in agent-sync assets:", cause);
        setBuiltinSeedError(isAgentSyncError(cause) ? cause.code : "unknown");
      })
      .finally(() => {
        if (!disposed) setBuiltinSeeding(false);
      });
    return () => {
      disposed = true;
    };
    // Run once on entering the built-in flow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [builtinSource]);

  useEffect(() => {
    if (!builtinSource || assets.data === null) return;
    const builtin = assets.data.find((asset) => asset.kind === "mcp" && asset.id === "mcphub");
    if (!builtin) return;
    setInstallSelection((previous) =>
      previous.some((entry) => entry.kind === builtin.kind && entry.id === builtin.id)
        ? previous
        : [builtin]
    );
  }, [assets.data, builtinSource, setInstallSelection]);

  // A different source means a different asset list; the previous selection
  // cannot be carried over, and the later steps belong to the old source.
  // Target or agent changes keep both.
  const changeSourceScope = (value: InstallScope) => {
    setSourceScope(value);
    setSourceProjectId(value === "project" ? sourceProjectId : "");
    setInstallSelection([]);
    setOutcome(null);
    setStep(1);
    setReached(1);
  };
  const changeSourceProject = (value: string) => {
    setSourceProjectId(value);
    setInstallSelection([]);
    setOutcome(null);
    setStep(1);
    setReached(1);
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

  const sourceReady =
    sourceScope === "global" || (sourceProjectId !== "" && projectBound(sourceProjectId));
  const targetReady =
    targetScope === "global" || (targetProjectId !== "" && projectBound(targetProjectId));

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

  // Load a project source's assets when the picker needs them.
  useEffect(() => {
    if (step < 2 || sourceScope !== "project" || sourceProjectId === "") {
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

  const sourceAssets = useMemo<PickerAsset[]>(() => {
    if (builtinSource) {
      return (assets.data ?? []).filter((asset) => asset.kind === "mcp" && asset.id === "mcphub");
    }
    return sourceScope === "global" ? (assets.data ?? []) : (projectAssets ?? []);
  }, [assets.data, builtinSource, projectAssets, sourceScope]);
  const sourceLoading =
    builtinSource || sourceScope === "global"
      ? (builtinSeeding && assets.data === null) || (assets.loading && assets.data === null)
      : projectLoading;
  const sourceError = builtinSource
    ? (builtinSeedError ?? assets.error)
    : sourceScope === "global"
      ? assets.error
      : projectError;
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
    if (step < 2 || availabilityRequestKey === null || !sourceReady || !targetReady) {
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

  // The supportedAgents of each asset. A project summary carries the list; a
  // global summary does not, so it comes from the availability plan, which the
  // engine answers for every agent.
  const supportedByAsset = useMemo(() => {
    const map = new Map<string, string[]>();
    if (sourceScope === "project") {
      for (const asset of sourceAssets) {
        if (asset.supportedAgents) {
          map.set(assetKey(asset.kind, asset.id), asset.supportedAgents);
        }
      }
      return map;
    }
    const availabilityPlan = availability?.plan ?? null;
    if (availabilityPlan === null) return map;
    for (const target of availabilityPlan.targets) {
      if (!target.inSupportedAgents) continue;
      const key = assetKey(target.assetType, target.assetId);
      const list = map.get(key) ?? [];
      if (!list.includes(target.agent)) list.push(target.agent);
      map.set(key, list);
    }
    return map;
  }, [availability, sourceAssets, sourceScope]);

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
    if (step !== 3 || planRequestKey === null || !sourceReady || !targetReady) {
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
    // `planRequestKey` captures the selection, the source, the target and the
    // agent; `step` re-runs it when the preflight step is entered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planRequestKey, step, sourceReady, targetReady]);

  const installableCount = selectedAssets.filter(
    (asset) => availabilityMap.get(assetKey(asset.kind, asset.id))?.available === true
  ).length;

  const canInstall =
    step === 3 &&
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

  // A same-store install only materializes; a cross-store install copies first.
  const sameStore =
    sourceScope === targetScope &&
    (sourceScope === "global" || sourceProjectId === targetProjectId);
  const crossAction: "fork" | "merge" | null = sameStore
    ? null
    : targetScope === "global"
      ? "merge"
      : "fork";

  const effectiveWrites = useMemo(() => (plan?.writes ?? []).filter(isEffective), [plan]);
  const effectiveMcpWrites = useMemo(() => (plan?.mcpWrites ?? []).filter(isEffective), [plan]);
  const selectedFileCount = effectiveWrites.length;
  const noChanges =
    plan !== null &&
    (plan.writes.length > 0 || plan.mcpWrites.length > 0) &&
    selectedFileCount === 0 &&
    effectiveMcpWrites.length === 0;

  const versionByAsset = useMemo(() => {
    const map = new Map<string, string>();
    for (const asset of sourceAssets) map.set(assetKey(asset.kind, asset.id), asset.version);
    return map;
  }, [sourceAssets]);

  const filteredAssets = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === "") return sourceAssets;
    return sourceAssets.filter(
      (asset) =>
        asset.id.toLowerCase().includes(needle) || asset.name.toLowerCase().includes(needle)
    );
  }, [query, sourceAssets]);

  const selectableVisible = useMemo(
    () =>
      filteredAssets.filter(
        (asset) => availabilityMap.get(assetKey(asset.kind, asset.id))?.available === true
      ),
    [availabilityMap, filteredAssets]
  );
  const allVisibleSelected =
    selectableVisible.length > 0 &&
    selectableVisible.every((asset) => selectedKeys.has(assetKey(asset.kind, asset.id)));
  const someVisibleSelected = selectableVisible.some((asset) =>
    selectedKeys.has(assetKey(asset.kind, asset.id))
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

  const toggleAllVisible = () => {
    const keys = selectableVisible.map((asset) => assetKey(asset.kind, asset.id));
    if (allVisibleSelected) {
      const remove = new Set(keys);
      setInstallSelection((previous) =>
        previous.filter((entry) => !remove.has(assetKey(entry.kind, entry.id)))
      );
    } else {
      setInstallSelection((previous) => {
        const existing = new Set(previous.map((entry) => assetKey(entry.kind, entry.id)));
        const additions = selectableVisible.filter(
          (asset) => !existing.has(assetKey(asset.kind, asset.id))
        );
        return [...previous, ...additions];
      });
    }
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

  const goToStep = (next: Step) => {
    setStep(next);
    setReached((previous) => (next > previous ? next : previous));
  };

  useEffect(() => {
    if (!stepFocusReadyRef.current) {
      stepFocusReadyRef.current = true;
      return;
    }
    stepHeadingRef.current?.focus({ preventScroll: true });
  }, [step]);

  // Forward jumps still need a ready source and target, and preflight still
  // needs a selection. The step currently open stays clickable.
  const stepReachable = (value: Step) => {
    if (value === step) return true;
    if (value > reached) return false;
    if (value > step && !canContinue) return false;
    if (value === 3 && selectedAssets.length === 0) return false;
    return true;
  };

  const renderStepper = () => (
    <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
      {([1, 2, 3] as Step[]).map((value, index) => {
        const reachable = stepReachable(value);
        return (
          <li key={value} className="flex items-center gap-1.5">
            {index > 0 && <ChevronRight className="text-muted-foreground/60 size-3.5 shrink-0" />}
            <button
              type="button"
              aria-current={value === step ? "step" : undefined}
              onClick={() => reachable && goToStep(value)}
              disabled={!reachable || installing}
              className={cn(
                "flex items-center gap-1.5 rounded-full px-1 py-0.5 transition-colors",
                reachable ? "cursor-pointer" : "cursor-default",
                value !== step && reachable && "hover:bg-accent/40"
              )}
            >
              <span
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-full border text-[10px] font-semibold",
                  value === step
                    ? "border-primary bg-primary text-primary-foreground"
                    : reachable
                      ? "border-primary/40 text-primary"
                      : "border-border text-muted-foreground"
                )}
              >
                {value}
              </span>
              <span
                className={cn(
                  value === step ? "text-foreground font-medium" : "text-muted-foreground"
                )}
              >
                {t(STEP_KEYS[value])}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );

  const renderScopeCard = (which: "source" | "target") => {
    const isSource = which === "source";
    const scope = isSource ? sourceScope : targetScope;
    const projectId = isSource ? sourceProjectId : targetProjectId;
    const store = isSource ? sourceStore : targetStore;
    const changeScope = isSource ? changeSourceScope : changeTargetScope;
    const changeProject = isSource ? changeSourceProject : changeTargetProject;
    const storeMissing =
      store.error === "repo-not-initialized"
        ? t("agent-sync.install.projectStoreMissing")
        : store.error !== null
          ? t(agentSyncErrorKey(store.error))
          : undefined;

    if (isSource && builtinSource) {
      return (
        <section className="bg-card shadow-soft flex flex-col gap-3 rounded-lg border px-4 py-3">
          <div className="min-w-0 space-y-0.5">
            <h3 className="text-sm font-semibold">{t("agent-sync.install.source")}</h3>
            <p className="text-muted-foreground text-xs">{t("agent-sync.install.sourceHint")}</p>
          </div>
          <div className="border-primary/50 bg-primary/5 flex min-w-0 flex-col gap-2 rounded-lg border p-3">
            <div className="flex min-w-0 items-center gap-2">
              <span className="bg-primary/10 text-primary flex size-7 shrink-0 items-center justify-center rounded-md">
                <Sparkles className="size-4" />
              </span>
              <span className="min-w-0 flex-1 text-sm font-medium">
                {t("agent-sync.install.sourceBuiltin")}
              </span>
              <span className="border-primary bg-primary text-primary-foreground flex size-4 shrink-0 items-center justify-center rounded-full border">
                <Check className="size-3" />
              </span>
            </div>
            <p className="text-muted-foreground text-xs">{t("agent-sync.install.builtinHint")}</p>
          </div>
        </section>
      );
    }

    return (
      <section className="bg-card shadow-soft flex flex-col gap-3 rounded-lg border px-4 py-3">
        <div className="min-w-0 space-y-0.5">
          <h3 className="text-sm font-semibold">
            {t(isSource ? "agent-sync.install.source" : "agent-sync.install.target")}
          </h3>
          <p className="text-muted-foreground text-xs">
            {t(isSource ? "agent-sync.install.sourceHint" : "agent-sync.install.targetHint")}
          </p>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <OptionCard
            selected={scope === "global"}
            disabled={installing}
            icon={FolderGit2}
            title={t(
              isSource ? "agent-sync.install.sourceGlobal" : "agent-sync.install.targetGlobal"
            )}
            hint={t("agent-sync.install.globalHint")}
            onSelect={() => changeScope("global")}
          >
            <StoreFacts
              loading={status.loading && repo === null}
              path={repo?.path}
              branch={repo?.branch}
              head={repo?.head}
              clean={repo?.clean}
              missing={
                repo !== null && !repo.initialized
                  ? t("agent-sync.repo.uninitialized")
                  : repo === null && status.error !== null
                    ? t(agentSyncErrorKey(status.error))
                    : undefined
              }
              compact
            />
          </OptionCard>

          <OptionCard
            selected={scope === "project"}
            disabled={installing}
            icon={GitFork}
            title={t(
              isSource ? "agent-sync.install.sourceProject" : "agent-sync.install.targetProject"
            )}
            hint={t("agent-sync.install.projectHint")}
            onSelect={() => changeScope("project")}
          >
            <ProjectPicker
              id={`agent-sync-install-${which}-project`}
              label={t(
                isSource
                  ? "agent-sync.install.sourceProjectLabel"
                  : "agent-sync.install.targetProjectLabel"
              )}
              value={projectId}
              onChange={changeProject}
              projects={projects}
              disabled={installing}
            />
            {projectId !== "" && !projectBound(projectId) && (
              <p className="text-muted-foreground text-xs">{t("agent-sync.install.unboundHint")}</p>
            )}
            {projectId !== "" && projectBound(projectId) && (
              <StoreFacts
                loading={store.loading}
                path={store.status?.path}
                branch={store.status?.branch}
                head={store.status?.head}
                clean={store.status?.clean}
                missing={
                  storeMissing ??
                  (store.status !== null && !store.status.initialized
                    ? t("agent-sync.install.projectStoreMissing")
                    : undefined)
                }
                compact
              />
            )}
          </OptionCard>
        </div>
      </section>
    );
  };

  const renderStepOne = () => (
    <div className="space-y-3">
      <section className="bg-card shadow-soft flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3">
        <div className="min-w-0 flex-1 space-y-0.5">
          <h3 className="text-sm font-semibold">
            <Label htmlFor="agent-sync-install-agent" className="text-sm font-semibold">
              {t("agent-sync.install.agent")}
            </Label>
          </h3>
          <p className="text-muted-foreground text-xs">{t("agent-sync.install.agentHint")}</p>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <AgentChip agent={agent} />
          <Select value={agent} onValueChange={setAgent} disabled={installing}>
            <SelectTrigger
              id="agent-sync-install-agent"
              size="sm"
              className="w-48 max-w-full min-w-0 text-xs"
            >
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
        </div>
      </section>

      {renderScopeCard("source")}
      {renderScopeCard("target")}
    </div>
  );

  const renderAssetPicker = () => {
    if (sourceLoading) {
      return (
        <div className="space-y-2 p-3">
          {[0, 1, 2, 3, 4].map((index) => (
            <Skeleton key={index} className="h-12 w-full" />
          ))}
        </div>
      );
    }

    if (sourceError !== null) {
      return (
        <div className="space-y-2 p-3 text-sm">
          <p className="text-foreground flex items-start gap-1.5 break-words">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red-600 dark:text-red-400" />
            <span className="min-w-0 flex-1">{t(agentSyncErrorKey(sourceError))}</span>
          </p>
          {sourceScope === "project" && sourceError === "repo-not-initialized" && (
            <p className="text-muted-foreground text-xs">
              {t("agent-sync.install.projectStoreMissing")}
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
        <p className="text-foreground flex items-start gap-1.5 p-3 text-sm break-words">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red-600 dark:text-red-400" />
          <span className="min-w-0 flex-1">{t(agentSyncErrorKey(availabilityError))}</span>
        </p>
      );
    }

    if (sourceAssets.length === 0) {
      return (
        <p className="text-muted-foreground p-3 text-sm">
          {t("agent-sync.install.noSourceAssets")}
        </p>
      );
    }

    if (filteredAssets.length === 0) {
      return (
        <p className="text-muted-foreground p-3 text-sm">{t("agent-sync.assets.noResults")}</p>
      );
    }

    return (
      <div className="space-y-2 p-3">
        {KIND_ORDER.map((kind) => {
          const group = filteredAssets.filter((asset) => asset.kind === kind);
          if (group.length === 0) return null;

          return (
            <div key={kind} className="border-border overflow-hidden rounded-lg border">
              <div className="bg-muted/40 text-muted-foreground flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium tracking-wide uppercase">
                <KindIcon kind={kind} className="size-5 rounded-sm" />
                <span>{t(KIND_KEYS[kind])}</span>
                <span className="ml-auto tabular-nums">{group.length}</span>
              </div>
              <ul className="divide-border divide-y">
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
                  // An empty list means every agent, both in a project summary
                  // and in the availability plan.
                  const supported = supportedByAsset.get(key);
                  const supportedLabel =
                    supported === undefined
                      ? null
                      : supported.length === 0 || supported.length === AGENT_IDS.length
                        ? t("agent-sync.install.allAgents")
                        : `${supported
                            .slice(0, 3)
                            .map((id) => agentLabel(id))
                            .join(", ")}${supported.length > 3 ? ` +${supported.length - 3}` : ""}`;

                  return (
                    <li key={key}>
                      <label
                        className={cn(
                          "flex items-start gap-2.5 px-3 py-2 text-xs transition-colors",
                          selectable
                            ? "hover:bg-accent/30 cursor-pointer"
                            : "cursor-not-allowed opacity-60"
                        )}
                      >
                        <Checkbox
                          className="mt-0.5"
                          checked={checked}
                          disabled={
                            !selectable ||
                            installing ||
                            !availabilityCurrent ||
                            availability.pending
                          }
                          onCheckedChange={() => toggleAsset(asset)}
                        />
                        <KindIcon kind={asset.kind} className="size-7 rounded-md" />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span
                              className="truncate text-sm font-medium"
                              title={asset.name || asset.id}
                            ></span>
                            <span className="text-muted-foreground font-mono text-[11px]">
                              {asset.version}
                            </span>
                            {asset.state !== "ready" && <StateBadge state={asset.state} />}
                          </div>
                          <div className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                            <span className="truncate font-mono" title={asset.id}>
                              {asset.id}
                            </span>
                            {supportedLabel && (
                              <>
                                <span aria-hidden>·</span>
                                <span className="min-w-0 truncate">
                                  {t("agent-sync.assets.supportedAgents")}: {supportedLabel}
                                </span>
                              </>
                            )}
                          </div>
                          {!selectable && availability.reason && (
                            <p className="text-muted-foreground line-clamp-2 text-[11px]">
                              {availability.reason}
                            </p>
                          )}
                        </div>
                        {availability.pending ? (
                          <span className="text-muted-foreground mt-0.5 shrink-0 text-[11px]">
                            {t("agent-sync.install.checkingAvailability")}
                          </span>
                        ) : selectable ? (
                          <ToneBadge tone="emerald" className="mt-0.5">
                            {t("agent-sync.install.available")}
                          </ToneBadge>
                        ) : (
                          <ToneBadge tone="muted" className="mt-0.5">
                            {t("agent-sync.install.assetUnsupported")}
                          </ToneBadge>
                        )}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>
    );
  };

  const renderSummary = () => {
    const sourceLabel =
      sourceScope === "global"
        ? t("agent-sync.install.scopeGlobalShort")
        : projectName(sourceProjectId);
    const targetLabel =
      targetScope === "global"
        ? t("agent-sync.install.scopeGlobalShort")
        : projectName(targetProjectId);

    return (
      <section className="bg-card shadow-soft flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="max-w-48 truncate text-sm font-semibold" title={sourceLabel}>
            {sourceLabel}
          </span>
          <ArrowRight className="text-muted-foreground size-4 shrink-0" />
          <span className="max-w-48 truncate text-sm font-semibold" title={targetLabel}>
            {targetLabel}
          </span>
          {crossAction !== null && (
            <ToneBadge tone={crossAction === "fork" ? "sky" : "emerald"}>
              {crossAction === "fork"
                ? t("agent-sync.install.actionFork")
                : t("agent-sync.install.actionMerge")}
            </ToneBadge>
          )}
        </div>
        <AgentChip agent={agent} />
        <span className="text-muted-foreground text-xs tabular-nums">
          {t("agent-sync.install.summaryAssets", { count: selectedAssets.length })}
        </span>
        <span className="text-muted-foreground text-xs tabular-nums">
          {t("agent-sync.install.summaryFiles", { count: selectedFileCount })}
        </span>
        {crossAction !== null && (
          <span className="text-muted-foreground w-full text-xs">
            {crossAction === "fork"
              ? t("agent-sync.install.forkHint")
              : t("agent-sync.install.mergeHint")}
          </span>
        )}
      </section>
    );
  };

  const renderPlan = () => {
    if (selectedAssets.length === 0) {
      return <p className="text-muted-foreground text-sm">{t("agent-sync.install.empty")}</p>;
    }

    if (availabilityError !== null) {
      return (
        <p className="text-foreground flex items-start gap-1.5 text-sm break-words">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red-600 dark:text-red-400" />
          <span className="min-w-0 flex-1">{t(agentSyncErrorKey(availabilityError))}</span>
        </p>
      );
    }

    if (!targetReady || !sourceReady) {
      return <p className="text-muted-foreground text-sm">{t("agent-sync.install.noProjects")}</p>;
    }

    if (planError !== null && planKey === planRequestKey && plan === null) {
      return (
        <p className="text-foreground flex items-start gap-1.5 text-sm break-words">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red-600 dark:text-red-400" />
          <span className="min-w-0 flex-1">
            {t(agentSyncErrorKey(planError))}
            {planErrorDetail && <span className="text-muted-foreground"> — {planErrorDetail}</span>}
          </span>
        </p>
      );
    }

    if (!planCurrent || plan === null) {
      return (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className="h-14 w-full" />
          ))}
        </div>
      );
    }

    return (
      <div className="space-y-3">
        {noChanges && (
          <p className="text-muted-foreground text-sm">{t("agent-sync.install.planNoChanges")}</p>
        )}

        {plan.writes.length === 0 && plan.mcpWrites.length === 0 && (
          <p className="text-muted-foreground text-sm">{t("agent-sync.install.planEmpty")}</p>
        )}

        {renderMerges(plan.merge)}

        {writesByAgentDirectory(plan.writes).map(([writeAgent, directories]) => (
          <section key={`files:${writeAgent}`} className="border-border rounded-lg border">
            <header className="bg-muted/30 flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
              <AgentChip agent={writeAgent} />
              <span className="text-muted-foreground text-xs tabular-nums">
                {t("agent-sync.install.planFileCount", {
                  count: directories.reduce<number>((total, entry) => total + entry[1].length, 0),
                })}
              </span>
            </header>
            <div className="space-y-2 px-3 py-2 text-xs">
              {directories.map(([directory, writes]) => (
                <div key={`${writeAgent}:${directory}`} className="space-y-1">
                  <PathText path={directory} maxLength={72} />
                  <ul className="space-y-1">
                    {writes.map((write) => (
                      <li
                        key={`${write.agent}:${write.assetId}:${write.path}`}
                        className={cn(
                          "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5",
                          !isEffective(write) && "opacity-60"
                        )}
                      >
                        <span className="font-medium">{write.path.replace(/^.*[\\/]/, "")}</span>
                        <span className="text-muted-foreground">{write.assetId}</span>
                        <span className="text-muted-foreground font-mono text-[11px]">
                          {versionByAsset.get(assetKey(write.assetType, write.assetId))}
                        </span>
                        <ToneBadge
                          tone={
                            write.action === "create"
                              ? "emerald"
                              : write.action === "update"
                                ? "sky"
                                : "muted"
                          }
                        >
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
          </section>
        ))}

        {mcpByAgent(plan.mcpWrites).map(([writeAgent, writes]) => (
          <section key={`mcp:${writeAgent}`} className="border-border rounded-lg border">
            <header className="bg-muted/30 flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
              <AgentChip agent={writeAgent} />
              <span className="text-muted-foreground text-xs">
                {t("agent-sync.install.mcpPreview")}
              </span>
            </header>
            <ul className="space-y-2 px-3 py-2 text-xs">
              {writes.map((write) => (
                <li
                  key={`${write.agent}:${write.server}`}
                  className={cn("space-y-0.5", !isEffective(write) && "opacity-60")}
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-medium">{write.server}</span>
                    <ToneBadge
                      tone={
                        write.action === "create"
                          ? "emerald"
                          : write.action === "update"
                            ? "sky"
                            : "muted"
                      }
                    >
                      {t(`agent-sync.install.action.${write.action}`, {
                        defaultValue: write.action,
                      })}
                    </ToneBadge>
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
          </section>
        ))}

        {plan.blocked.length > 0 && (
          <section className="border-destructive/40 bg-destructive/5 space-y-1 rounded-lg border px-3 py-2 text-xs">
            <h4 className="text-foreground inline-flex items-center gap-1.5 font-medium">
              <AlertTriangle className="size-3.5 shrink-0 text-red-600 dark:text-red-400" />
              {t("agent-sync.install.planBlocked")} ({plan.blocked.length})
            </h4>
            <ul className="space-y-0.5">
              {plan.blocked.map((blocked, index) => (
                <li key={`${blocked.path}:${index}`} className="break-words">
                  {blocked.reason}
                </li>
              ))}
            </ul>
          </section>
        )}

        {plan.warnings.length > 0 && (
          <section className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs">
            <h4 className="font-medium text-amber-700 dark:text-amber-400">
              {t("agent-sync.install.planWarnings")} ({plan.warnings.length})
            </h4>
            <ul className="space-y-0.5">
              {plan.warnings.map((warning, index) => (
                <li key={`${warning}:${index}`} className="break-words">
                  {warning}
                </li>
              ))}
            </ul>
          </section>
        )}

        {plan.skipped.length > 0 && (
          <details className="text-muted-foreground text-xs">
            <summary className="cursor-pointer font-medium">
              {t("agent-sync.install.planSkipped")} ({plan.skipped.length})
            </summary>
            <ul className="mt-1 space-y-0.5">
              {plan.skipped.map((reason, index) => (
                <li key={`${reason}:${index}`} className="break-words">
                  {reason}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    );
  };

  const renderMerges = (merges: MergeOutcome[]) => {
    if (merges.length === 0) return null;

    // `v3 → v4` when the merge publishes a new patch, the single version
    // otherwise; a noop merge only names the version it left alone.
    const versionLabel = (entry: MergeOutcome) => {
      const from = entry.sourceVersion;
      const to = entry.targetVersion;
      if (from && to && from !== to) {
        return t("agent-sync.install.mergeVersions", { from, to });
      }
      const version = to ?? from;
      return version ? t("agent-sync.install.mergeVersion", { version }) : "";
    };

    return (
      <section className="border-border rounded-lg border">
        <header className="bg-muted/30 flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
          <span className="text-sm font-medium">{t("agent-sync.install.mergeTitle")}</span>
          <span className="text-muted-foreground text-xs">
            {t("agent-sync.install.mergeVersionHint")}
          </span>
        </header>
        <ul className="divide-border divide-y text-xs">
          {merges.map((entry) => (
            <li
              key={`${entry.kind}:${entry.id}`}
              className="flex flex-wrap items-center gap-2 px-3 py-2"
            >
              <KindIcon kind={entry.kind} className="size-6" />
              <span className="min-w-0 flex-1 truncate font-medium" title={entry.id}>
                {entry.id}
              </span>
              <span className="text-muted-foreground font-mono">{versionLabel(entry)}</span>
              <ToneBadge
                tone={
                  entry.action === "updated"
                    ? "emerald"
                    : entry.action === "created"
                      ? "sky"
                      : "muted"
                }
              >
                {t(`agent-sync.install.mergeAction.${entry.action}`, {
                  defaultValue: entry.action,
                })}
              </ToneBadge>
            </li>
          ))}
        </ul>
      </section>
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
                <span className="min-w-0 flex-1 truncate font-medium" title={entry.assetId}>
                  {entry.assetId}
                </span>
                <span className="text-muted-foreground font-mono">{entry.version}</span>
                <span className="text-muted-foreground tabular-nums">
                  {t("agent-sync.install.outcomeTargets", { count: entry.targets.length })}
                </span>
              </li>
            ))}
          </ul>
        )}

        {renderMerges(outcome.merge)}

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
            <h4 className="text-foreground inline-flex items-center gap-1.5 text-xs font-medium">
              <AlertTriangle className="size-3.5 shrink-0 text-red-600 dark:text-red-400" />
              {t("agent-sync.install.blocked")}
            </h4>
            <ul className="space-y-0.5 text-xs">
              {outcome.blocked.map((file) => (
                <li key={file.path} className="flex flex-wrap items-baseline gap-1">
                  <PathText path={file.path} maxLength={64} />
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
              <span className="min-w-0 flex-1 truncate font-medium" title={asset.name || asset.id}>
                {asset.name || asset.id}
              </span>
              <span className="text-muted-foreground font-mono">{asset.version}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  };

  const showOutcome = outcome !== null;
  const showTrust = pendingTrust !== null;
  const showSteps = !showTrust && !showOutcome;

  const primaryLabel = installing
    ? t("agent-sync.install.installing")
    : crossAction === "fork"
      ? t("agent-sync.install.actionFork")
      : crossAction === "merge"
        ? t("agent-sync.install.actionMerge")
        : selectedInstalled
          ? t("agent-sync.install.update")
          : t("agent-sync.install.install");

  const primaryIcon = installing ? (
    <RefreshCw className="animate-spin" />
  ) : crossAction === "fork" ? (
    <GitFork />
  ) : crossAction === "merge" ? (
    <GitMerge />
  ) : (
    <Download />
  );

  return (
    <div className="short:gap-2 flex h-full flex-col gap-3">
      <section className="bg-card shadow-soft short:gap-y-1 short:py-2 flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3">
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-sm font-semibold">{t("agent-sync.install.title")}</h2>
          <p className="text-muted-foreground text-xs">
            {showTrust
              ? t("agent-sync.install.trustTitle")
              : showOutcome
                ? t("agent-sync.install.outcome")
                : t(STEP_DESCRIPTION_KEYS[step])}
          </p>
        </div>
        {showSteps ? (
          renderStepper()
        ) : (
          <span className="text-muted-foreground text-xs tabular-nums">
            {t("agent-sync.install.selectedCount", { count: selectedAssets.length })}
          </span>
        )}
      </section>

      {showSteps && (
        <h3 ref={stepHeadingRef} tabIndex={-1} className="sr-only">
          {t(STEP_KEYS[step])} — {t(STEP_DESCRIPTION_KEYS[step])}
        </h3>
      )}

      {showTrust || showOutcome ? (
        <section className="bg-card shadow-soft min-h-40 flex-1 space-y-4 overflow-y-auto rounded-lg border px-4 py-4">
          {showTrust ? renderTrust() : renderOutcome()}
        </section>
      ) : step === 1 ? (
        <section className="min-h-40 flex-1 overflow-y-auto">{renderStepOne()}</section>
      ) : step === 2 ? (
        <section className="bg-card shadow-soft flex min-h-52 flex-1 flex-col overflow-hidden rounded-lg border">
          <header className="border-border flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2.5">
            <div className="relative min-w-0 flex-1">
              <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("agent-sync.assets.search")}
                aria-label={t("agent-sync.assets.search")}
                className="h-8 pl-8 text-xs"
              />
            </div>
            <label className="text-muted-foreground flex shrink-0 cursor-pointer items-center gap-1.5 text-xs">
              <Checkbox
                checked={allVisibleSelected ? true : someVisibleSelected ? "indeterminate" : false}
                disabled={selectableVisible.length === 0 || installing}
                onCheckedChange={toggleAllVisible}
              />
              {t("agent-sync.install.selectAll")}
            </label>
            <AgentChip agent={agent} />
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto">{renderAssetPicker()}</div>
        </section>
      ) : (
        <div className="short:gap-2 flex flex-1 flex-col gap-3">
          {renderSummary()}
          <section className="bg-card shadow-soft min-h-36 flex-1 overflow-y-auto rounded-lg border px-4 py-3">
            {renderPlan()}
            {actionError !== null && (
              <p className="text-foreground mt-3 flex items-start gap-1.5 text-xs break-words">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
                <span className="min-w-0 flex-1">{t(agentSyncErrorKey(actionError))}</span>
              </p>
            )}
          </section>
        </div>
      )}

      <section className="bg-card shadow-soft short:py-1.5 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-2.5">
        {showTrust ? (
          <>
            <span className="text-muted-foreground min-w-0 text-xs tabular-nums">
              {t("agent-sync.install.footerSelected", {
                count: selectedAssets.length,
                agent: agentLabel(agent),
              })}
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
                setStep(2);
                setReached(2);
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
            <Button onClick={() => goToStep(2)} disabled={!canContinue}>
              {t("agent-sync.install.next")}
              <ArrowRight />
            </Button>
          </>
        ) : step === 2 ? (
          <>
            <span className="text-muted-foreground text-xs tabular-nums">
              {t("agent-sync.install.footerSelected", {
                count: selectedAssets.length,
                agent: agentLabel(agent),
              })}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" onClick={() => goToStep(1)} disabled={installing}>
                <ArrowLeft />
                {t("agent-sync.install.back")}
              </Button>
              <Button
                variant="ghost"
                onClick={clearSelection}
                disabled={installing || selectedAssets.length === 0}
              >
                {t("agent-sync.install.clear")}
              </Button>
              <Button
                onClick={() => goToStep(3)}
                disabled={selectedAssets.length === 0 || !canContinue}
              >
                {t("agent-sync.install.next")}
                <ArrowRight />
              </Button>
            </div>
          </>
        ) : (
          <>
            <span className="text-muted-foreground text-xs">
              {t("agent-sync.install.reviewHint")}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" onClick={() => goToStep(2)} disabled={installing}>
                <ArrowLeft />
                {t("agent-sync.install.back")}
              </Button>
              <Button
                onClick={() => void runInstall(null)}
                disabled={!canInstall}
                title={selectedAssets.length === 0 ? t("agent-sync.install.empty") : undefined}
              >
                {primaryIcon}
                {primaryLabel}
              </Button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
