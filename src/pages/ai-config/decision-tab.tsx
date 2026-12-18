// The decision tab: scan this machine into the machine-local index and decide
// per candidate whether to import it into the repository working tree or to
// ignore it. Only "Import" writes the repository; publishing stays in the
// assets tab and is never triggered here.
//
// Layout matches the asset workspace: candidates on the left, the selected
// candidate's sources and file-level changes on the right.

import { AlertTriangle, Ban, FileText, Import, RefreshCw, ScanSearch, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  agentSyncErrorKey,
  agentSyncProjectScan,
  agentSyncProjectScanCandidateContent,
  agentSyncProjectScanCandidateDiff,
  agentSyncProjectScanDecision,
  agentSyncProjectScanImport,
  agentSyncProjectScanIndex,
  agentSyncScan,
  agentSyncScanCandidateContent,
  agentSyncScanCandidateDiff,
  agentSyncScanIgnore,
  agentSyncScanImport,
  isAgentSyncError,
  type AgentSyncActionError,
  type AssetKind,
  type ScanDecision,
  type ScanIndex,
  type ScanIndexAsset,
  type ScanIndexStatus,
} from "@/commands";
import {
  AgentChip,
  ChangeBadge,
  DECISION_KEYS,
  DecisionBadge,
  FilterChip,
  KIND_KEYS,
  KIND_ORDER,
  KindBadge,
  KindIcon,
  PathText,
  ScanStatusBadge,
  SectionLabel,
  ToneBadge,
  WorkspaceInspector,
  agentLabel,
  baseName,
  formatTime,
} from "@/components/agent-sync/display";
import { CandidateFilePreviewDialog } from "@/components/agent-sync/file-preview";
import { Button } from "@/components/ui/button";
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncPage } from "./context";
import { cn } from "@/lib/utils";

const STATUS_ORDER: ScanIndexStatus[] = ["new", "changed", "conflict", "unchanged", "removed"];

const STATUS_TONES: Record<ScanIndexStatus, "emerald" | "sky" | "destructive" | "amber" | "muted"> =
  {
    new: "emerald",
    changed: "sky",
    conflict: "destructive",
    unchanged: "muted",
    removed: "amber",
  };

const STATUS_PRIORITY: Record<ScanIndexStatus, number> = {
  new: 0,
  changed: 1,
  conflict: 2,
  removed: 3,
  unchanged: 4,
};

type DecisionFilter = "all" | ScanDecision;

/** One candidate file the preview dialog is showing. */
type PreviewTarget = {
  key: string;
  kind: AssetKind;
  id: string;
  relativePath: string;
  title: string;
};

function assetKey(asset: ScanIndexAsset): string {
  return `${asset.kind}:${asset.id}`;
}

/**
 * Imported, ignored and already-matching candidates belong to the history
 * section; everything else still needs a decision.
 */
function isHistory(asset: ScanIndexAsset): boolean {
  return (
    asset.decision === "imported" || asset.decision === "ignore" || asset.status === "unchanged"
  );
}

function sourcePath(root: string, relativePath: string): string {
  return `${root.replace(/[\\/]+$/, "")}/${relativePath}`;
}

function assetLabel(asset: ScanIndexAsset): string {
  return asset.id;
}

export function DecisionTab() {
  const { t, language } = useAppTranslation();
  const { scan, status, assets: assetList } = useAgentSyncPage();

  const [scope, setScope] = useState<"global" | "project">("global");
  const [projectId, setProjectId] = useState("");
  const [projectIndex, setProjectIndex] = useState<ScanIndex | null>(null);
  const [projectLoading, setProjectLoading] = useState(false);
  const [projectError, setProjectError] = useState<AgentSyncActionError | null>(null);
  const [projectErrorDetail, setProjectErrorDetail] = useState<string | null>(null);
  const [projectTicket, setProjectTicket] = useState(0);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [decisionFilter, setDecisionFilter] = useState<DecisionFilter>("all");
  const [detailOpen, setDetailOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const [scanning, setScanning] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewTarget | null>(null);

  const projects = useMemo(() => status.data?.global.projects ?? [], [status.data]);
  const isProject = scope === "project";

  // Keep a valid project selected while the project scope is active.
  useEffect(() => {
    if (projects.length === 0) {
      if (projectId !== "") setProjectId("");
      return;
    }
    if (!projects.some((project) => project.id === projectId)) {
      setProjectId(projects[0].id);
    }
  }, [projects, projectId]);

  // Load the project index when the project scope or the project changes.
  // It is a different file from the global index and never mixes with it.
  useEffect(() => {
    if (!isProject || projectId === "") return;
    let disposed = false;
    setProjectLoading(true);
    setProjectError(null);
    setProjectErrorDetail(null);
    setProjectIndex(null);

    agentSyncProjectScanIndex(projectId)
      .then((next) => {
        if (!disposed) setProjectIndex(next);
      })
      .catch((cause: unknown) => {
        if (disposed) return;
        console.error("Failed to load the project scan index:", cause);
        setProjectError(isAgentSyncError(cause) ? cause.code : "unknown");
        setProjectErrorDetail(isAgentSyncError(cause) ? cause.message : null);
      })
      .finally(() => {
        if (!disposed) setProjectLoading(false);
      });

    return () => {
      disposed = true;
    };
  }, [isProject, projectId, projectTicket]);

  const index = isProject ? projectIndex : scan.data;
  const indexLoading = isProject ? projectLoading : scan.loading;
  const indexError = isProject ? projectError : scan.error;
  const indexErrorDetail = isProject ? projectErrorDetail : scan.errorDetail;
  const refreshIndex = isProject ? () => setProjectTicket((ticket) => ticket + 1) : scan.refresh;
  const selectedProject = projects.find((project) => project.id === projectId);
  const projectRoot = selectedProject?.root.trim() ?? "";
  const canScan = !isProject || (projectId !== "" && projectRoot !== "");
  const projectUnbound = isProject && projectId !== "" && projectRoot === "";
  const assets = useMemo(() => index?.assets ?? [], [index]);

  const counts = useMemo(() => {
    const statuses: Record<ScanIndexStatus, number> = {
      new: 0,
      changed: 0,
      conflict: 0,
      unchanged: 0,
      removed: 0,
    };
    const decisions: Record<DecisionFilter, number> = {
      all: assets.length,
      pending: 0,
      imported: 0,
      ignore: 0,
    };

    for (const asset of assets) {
      statuses[asset.status] += 1;
      decisions[asset.decision] += 1;
    }

    return { statuses, decisions };
  }, [assets]);

  const actionableCount = assets.filter(
    (asset) =>
      asset.status !== "unchanged" && asset.status !== "removed" && asset.decision === "pending"
  ).length;
  const pendingCount = actionableCount;

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();

    return assets
      .filter((asset) => decisionFilter === "all" || asset.decision === decisionFilter)
      .filter((asset) => {
        if (needle === "") return true;
        return [
          asset.id,
          asset.winner,
          ...asset.sources.map((source) => `${source.agent} ${source.relativePath}`),
        ]
          .join(" ")
          .toLowerCase()
          .includes(needle);
      })
      .slice()
      .sort(
        (left, right) =>
          STATUS_PRIORITY[left.status] - STATUS_PRIORITY[right.status] ||
          KIND_ORDER.indexOf(left.kind) - KIND_ORDER.indexOf(right.kind) ||
          assetLabel(left).localeCompare(assetLabel(right))
      );
  }, [assets, decisionFilter, search]);

  const pendingVisible = useMemo(() => visible.filter((asset) => !isHistory(asset)), [visible]);
  const historyVisible = useMemo(() => visible.filter(isHistory), [visible]);

  const selected = useMemo(() => {
    if (selectedKey === null) return null;
    return assets.find((asset) => assetKey(asset) === selectedKey) ?? null;
  }, [assets, selectedKey]);

  const visibleSelected = useMemo(() => {
    if (selectedKey === null) return null;
    return visible.find((asset) => assetKey(asset) === selectedKey) ?? null;
  }, [selectedKey, visible]);

  const clearFilters = () => {
    setSearch("");
    setDecisionFilter("all");
  };

  const backToList = () => {
    const key = selectedKey;
    setDetailOpen(false);
    window.requestAnimationFrame(() => {
      const row = Array.from(
        listRef.current?.querySelectorAll<HTMLElement>("[data-candidate-key]") ?? []
      ).find((element) => element.dataset.candidateKey === key);
      row?.focus();
    });
  };

  // Keep a selection in a list that just changed: prefer an actionable
  // candidate, then the first row, and drop a selection that no longer exists.
  useEffect(() => {
    if (assets.length === 0) {
      if (selectedKey !== null) setSelectedKey(null);
      return;
    }
    if (selectedKey !== null && assets.some((asset) => assetKey(asset) === selectedKey)) {
      return;
    }
    const first = assets.find((asset) => asset.status === "new") ?? assets[0];
    setSelectedKey(assetKey(first));
  }, [assets, selectedKey]);

  const showError = (cause: unknown) => {
    console.error("Agent-sync decision failed:", cause);
    toast.error(t(agentSyncErrorKey(isAgentSyncError(cause) ? cause.code : "unknown")));
  };

  const runScan = async () => {
    if (!canScan) return;
    setScanning(true);

    try {
      if (isProject) {
        const next = await agentSyncProjectScan(projectId);
        setProjectIndex(next);
      } else {
        const next = await agentSyncScan();
        scan.apply(next);
      }
      toast.success(t("agent-sync.decision.scanned"));
    } catch (cause: unknown) {
      showError(cause);
    } finally {
      setScanning(false);
    }
  };

  const importAsset = async (asset: ScanIndexAsset) => {
    if (isProject && projectId === "") return;
    setBusyKey(assetKey(asset));

    try {
      const outcome = isProject
        ? await agentSyncProjectScanImport(projectId, asset.kind, asset.id)
        : await agentSyncScanImport(asset.kind, asset.id);
      toast.success(
        t("agent-sync.decision.importedToast", {
          version: outcome.version,
          files: outcome.files,
        })
      );
      // Move the row into the history immediately: the import already wrote
      // the decision to the index, and the status is unchanged until the
      // source edits it again. Waiting for a re-scan would show it as
      // "modified" in the meantime.
      const markImported = (previous: ScanIndex | null): ScanIndex | null =>
        previous === null
          ? previous
          : {
              ...previous,
              assets: previous.assets.map((entry) =>
                entry.kind === asset.kind && entry.id === asset.id
                  ? {
                      ...entry,
                      decision: "imported" as const,
                      status: "unchanged" as const,
                      changes: entry.changes.map((change) => ({
                        ...change,
                        status:
                          change.status === "removed" ? change.status : ("unchanged" as const),
                      })),
                    }
                  : entry
              ),
            };
      if (isProject) {
        setProjectIndex(markImported);
      } else {
        scan.apply(markImported(scan.data));
        assetList.refresh();
        status.refresh();
      }
    } catch (cause: unknown) {
      showError(cause);
    } finally {
      setBusyKey(null);
    }
  };

  const ignoreAsset = async (asset: ScanIndexAsset) => {
    if (isProject && projectId === "") return;
    setBusyKey(assetKey(asset));

    try {
      const next = isProject
        ? await agentSyncProjectScanDecision(projectId, asset.kind, asset.id, "ignore")
        : await agentSyncScanIgnore(asset.kind, asset.id);
      if (isProject) {
        setProjectIndex(next);
      } else {
        scan.apply(next);
      }
      toast.success(t("agent-sync.decision.ignoredToast"));
    } catch (cause: unknown) {
      showError(cause);
    } finally {
      setBusyKey(null);
    }
  };

  const openPreview = (asset: ScanIndexAsset, relativePath: string) => {
    setPreview({
      key: `${asset.kind}:${asset.id}:${relativePath}`,
      kind: asset.kind,
      id: asset.id,
      relativePath,
      title: baseName(relativePath) || relativePath,
    });
  };

  const renderRow = (asset: ScanIndexAsset) => {
    const key = assetKey(asset);
    const isSelected = key === selectedKey;

    return (
      <button
        key={key}
        type="button"
        data-candidate-key={key}
        aria-pressed={isSelected}
        title={assetLabel(asset)}
        onClick={() => {
          setSelectedKey(key);
          setDetailOpen(true);
        }}
        className={cn(
          "border-border focus-visible:outline-foreground short:py-1.5 flex w-full items-center gap-2.5 border-b border-l-2 px-3 py-2 text-left transition-colors last:border-b-0 focus-visible:outline-2 focus-visible:-outline-offset-2",
          isSelected ? "border-l-primary bg-accent/50" : "hover:bg-accent/30 border-l-transparent"
        )}
      >
        <KindIcon kind={asset.kind} />
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="block truncate text-sm font-medium">{assetLabel(asset)}</span>
          <span className="text-muted-foreground flex min-w-0 items-center gap-1 text-xs">
            <span className="truncate">{t(KIND_KEYS[asset.kind])}</span>
            <span aria-hidden>·</span>
            <span className="truncate">
              {t("agent-sync.decision.sourceCount", { count: asset.sources.length })}
            </span>
            <span aria-hidden>·</span>
            <span className="truncate">{t(DECISION_KEYS[asset.decision])}</span>
          </span>
        </span>
        <ScanStatusBadge status={asset.status} />
      </button>
    );
  };

  const renderInspector = () => {
    if (selected === null) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
          <Search className="text-muted-foreground/60 size-8" />
          <p className="text-muted-foreground text-sm">{t("agent-sync.decision.selectHint")}</p>
        </div>
      );
    }

    if (visibleSelected === null) {
      return (
        <div className="flex min-h-full flex-col items-center justify-center gap-3 p-8 text-center">
          <Search className="text-muted-foreground/60 size-8" />
          <p className="text-muted-foreground text-sm">
            {t("agent-sync.decision.selectFilteredHint")}
          </p>
          <Button variant="outline" size="sm" onClick={clearFilters}>
            {t("agent-sync.decision.clearFilters")}
          </Button>
        </div>
      );
    }

    const key = assetKey(selected);
    const busy = busyKey === key;
    const canImport =
      selected.status !== "unchanged" &&
      selected.status !== "removed" &&
      selected.decision !== "imported";
    const canIgnore = selected.status !== "removed" && selected.decision === "pending";

    return (
      <>
        <header className="border-border short:py-2 flex flex-col gap-2 border-b px-4 py-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <KindBadge kind={selected.kind} />
                <h2 className="min-w-0 text-base font-semibold break-words">
                  {assetLabel(selected)}
                </h2>
                <ScanStatusBadge status={selected.status} />
                <DecisionBadge decision={selected.decision} />
              </div>
              <p className="text-muted-foreground text-xs">
                {selected.winner
                  ? t("agent-sync.decision.winnerIs", {
                      agent: agentLabel(selected.winner),
                    })
                  : t("agent-sync.decision.noWinner")}
                {selected.existingVersion !== null && (
                  <>
                    {" · "}
                    {t("agent-sync.decision.version")}:{" "}
                    <span className="font-mono">{selected.existingVersion}</span>
                  </>
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                onClick={() => void importAsset(selected)}
                disabled={!canImport || busy}
              >
                {busy ? <RefreshCw className="animate-spin" /> : <Import />}
                {busy ? t("agent-sync.decision.importing") : t("agent-sync.decision.import")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void ignoreAsset(selected)}
                disabled={!canIgnore || busy}
              >
                <Ban />
                {busy ? t("agent-sync.decision.ignoring") : t("agent-sync.decision.ignore")}
              </Button>
            </div>
          </div>
        </header>

        <div className="short:gap-3 short:py-3 flex flex-col gap-5 p-4">
          <section className="space-y-2">
            <SectionLabel>{t("agent-sync.decision.sources")}</SectionLabel>
            {selected.sources.length === 0 ? (
              <p className="text-muted-foreground text-xs">{t("agent-sync.decision.noSources")}</p>
            ) : (
              <ul className="border-border divide-border divide-y rounded-md border text-xs">
                {selected.sources.map((source, position) => {
                  const isWinner = source.agent === selected.winner;
                  return (
                    <li
                      key={`${source.agent}:${source.root}:${source.relativePath}:${position}`}
                      className={
                        isWinner ? "space-y-1 bg-emerald-500/5 px-3 py-2" : "space-y-1 px-3 py-2"
                      }
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <AgentChip agent={source.agent} />
                        <span className="text-muted-foreground">
                          {source.scope === "global"
                            ? t("agent-sync.decision.scopeGlobal")
                            : t("agent-sync.decision.scopeProject")}
                        </span>
                        {isWinner && (
                          <ToneBadge tone="emerald">{t("agent-sync.decision.winner")}</ToneBadge>
                        )}
                        <span className="text-muted-foreground ml-auto font-mono">
                          #{source.priority}
                        </span>
                      </div>
                      <PathText
                        path={sourcePath(source.root, source.relativePath)}
                        maxLength={80}
                        copyable
                      />
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="space-y-2">
            <div className="flex items-center gap-2">
              <SectionLabel>{t("agent-sync.decision.changes")}</SectionLabel>
              <span className="text-muted-foreground text-xs tabular-nums">
                {selected.changes.length}
              </span>
            </div>
            {selected.changes.length === 0 ? (
              <p className="text-muted-foreground text-xs">{t("agent-sync.decision.noChanges")}</p>
            ) : (
              <ul className="border-border divide-border divide-y rounded-md border text-xs">
                {selected.changes.map((change) => (
                  <li key={change.path}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          title={t("agent-sync.decision.viewFile")}
                          aria-label={t("agent-sync.assets.previewFile", { path: change.path })}
                          onClick={() => openPreview(selected, change.path)}
                          className="group hover:bg-accent/40 focus-visible:outline-foreground flex w-full flex-wrap items-center gap-2 px-3 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2"
                        >
                          <ChangeBadge status={change.status} />
                          <PathText path={change.path} maxLength={80} showTooltip={false} />
                          <FileText className="text-muted-foreground ml-auto size-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="max-w-md font-mono break-all">
                        {change.path}
                      </TooltipContent>
                    </Tooltip>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {selected.excluded.length > 0 && (
            <section className="space-y-2">
              <SectionLabel>{t("agent-sync.decision.excluded")}</SectionLabel>
              <ul className="border-border divide-border divide-y rounded-md border text-xs">
                {selected.excluded.map((file) => (
                  <li
                    key={`${file.layer}:${file.path}`}
                    className="flex flex-wrap items-center gap-2 px-3 py-1.5"
                  >
                    <PathText path={file.path} maxLength={64} />
                    <span className="text-muted-foreground ml-auto">
                      {file.layer} · {file.rule}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {selected.conflicts.length > 0 && (
            <section className="space-y-2">
              <SectionLabel>{t("agent-sync.decision.conflicts")}</SectionLabel>
              <ul className="border-destructive/30 bg-destructive/5 divide-destructive/20 divide-y rounded-md border text-xs">
                {selected.conflicts.map((conflict, position) => (
                  <li
                    key={`${key}:${position}`}
                    className="text-foreground px-3 py-1.5 break-words"
                  >
                    {conflict}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="space-y-2">
            <SectionLabel>{t("agent-sync.assets.files")}</SectionLabel>
            <p className="text-muted-foreground text-xs">
              {t("agent-sync.assets.fileCount", { count: selected.files.length })}
            </p>
            {selected.files.length > 0 && (
              <details className="text-xs">
                <summary className="text-muted-foreground cursor-pointer">
                  {t("agent-sync.decision.showFiles")}
                </summary>
                <ul className="mt-1 space-y-0.5">
                  {selected.files.map((file) => (
                    <li key={file.relativePath}>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            title={t("agent-sync.decision.viewFile")}
                            aria-label={t("agent-sync.assets.previewFile", {
                              path: file.relativePath,
                            })}
                            onClick={() => openPreview(selected, file.relativePath)}
                            className="group hover:bg-accent/40 focus-visible:outline-foreground flex w-full items-center gap-1 rounded px-1 py-0.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2"
                          >
                            <PathText path={file.relativePath} maxLength={72} showTooltip={false} />
                            <FileText className="text-muted-foreground ml-auto size-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent side="top" className="max-w-md font-mono break-all">
                          {file.relativePath}
                        </TooltipContent>
                      </Tooltip>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>
        </div>
      </>
    );
  };

  const renderEmpty = () => (
    <section className="border-border bg-card shadow-soft flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
      <span className="bg-muted text-muted-foreground flex size-11 items-center justify-center rounded-full">
        <ScanSearch className="size-5" />
      </span>
      <div className="max-w-md space-y-1">
        <h2 className="text-sm font-semibold">{t("agent-sync.decision.neverScannedTitle")}</h2>
        <p className="text-muted-foreground text-sm">{t("agent-sync.decision.neverScanned")}</p>
      </div>
      <Button onClick={() => void runScan()} disabled={scanning || !canScan}>
        <ScanSearch className={scanning ? "animate-spin" : undefined} />
        {scanning ? t("agent-sync.scan.scanning") : t("agent-sync.scan.action")}
      </Button>
    </section>
  );

  return (
    <div className="short:gap-2 flex h-full flex-col gap-3">
      <section className="bg-card shadow-soft short:gap-y-1 short:py-1.5 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-4 py-3">
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-sm font-semibold">{t("agent-sync.decision.title")}</h2>
          <p className="text-muted-foreground text-xs">
            {index !== null
              ? t("agent-sync.decision.lastScan", { time: formatTime(index.scannedAt, language) })
              : indexLoading
                ? t("agent-sync.loading")
                : indexError === null && t("agent-sync.decision.neverScanned")}
            {index !== null && pendingCount > 0 && (
              <span className="ml-2">
                {t("agent-sync.decision.pendingCount", { count: pendingCount })}
              </span>
            )}
          </p>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <Label htmlFor="agent-sync-decision-scope" className="text-muted-foreground text-xs">
              {t("agent-sync.decision.scopeLabel")}
            </Label>
            <Select
              value={scope}
              onValueChange={(value) => {
                setScope(value as "global" | "project");
                setSelectedKey(null);
              }}
            >
              <SelectTrigger
                id="agent-sync-decision-scope"
                size="sm"
                className="w-32 max-w-40 min-w-0 text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="global">{t("agent-sync.decision.scopeGlobal")}</SelectItem>
                <SelectItem value="project">{t("agent-sync.decision.scopeProject")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {isProject &&
            (projects.length === 0 ? (
              <span className="text-muted-foreground text-xs">
                {t("agent-sync.decision.noProjects")}
              </span>
            ) : (
              <div className="flex min-w-0 items-center gap-1.5">
                <Label
                  htmlFor="agent-sync-decision-project"
                  className="text-muted-foreground text-xs"
                >
                  {t("agent-sync.decision.projectLabel")}
                </Label>
                <Select
                  value={projectId}
                  onValueChange={(value) => {
                    setProjectId(value);
                    setSelectedKey(null);
                  }}
                >
                  <SelectTrigger
                    id="agent-sync-decision-project"
                    size="sm"
                    className="w-48 max-w-56 min-w-0 text-xs"
                    title={selectedProject?.name || selectedProject?.id}
                  >
                    <SelectValue placeholder={t("agent-sync.decision.selectProject")}>
                      {selectedProject && (
                        <span className="truncate">
                          {selectedProject.name || selectedProject.id}
                        </span>
                      )}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {projects.map((project) => (
                        <SelectItem key={project.id} value={project.id}>
                          <span className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="min-w-0 break-words whitespace-normal">
                              {project.name || project.id}
                            </span>
                            {project.root.trim() === "" && (
                              <span className="text-muted-foreground shrink-0 text-[11px]">
                                {t("agent-sync.install.unbound")}
                              </span>
                            )}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
            ))}
          {projectUnbound && (
            <span className="text-muted-foreground text-xs">
              {t("agent-sync.decision.projectUnbound")}
            </span>
          )}
        </div>

        {index !== null && index.assets.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {STATUS_ORDER.map((status) =>
              counts.statuses[status] === 0 ? null : (
                <ToneBadge key={status} tone={STATUS_TONES[status]}>
                  {t(`agent-sync.scan.status.${status}`)}
                  <span className="tabular-nums opacity-70">{counts.statuses[status]}</span>
                </ToneBadge>
              )
            )}
          </div>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={refreshIndex} disabled={indexLoading}>
            <RefreshCw className={indexLoading ? "animate-spin" : undefined} />
            {indexLoading ? t("agent-sync.refreshing") : t("agent-sync.common.refresh")}
          </Button>
          <Button size="sm" onClick={() => void runScan()} disabled={scanning || !canScan}>
            <ScanSearch className={scanning ? "animate-spin" : undefined} />
            {scanning ? t("agent-sync.scan.scanning") : t("agent-sync.scan.action")}
          </Button>
        </div>
      </section>

      {indexError !== null && (
        <section
          role="alert"
          className="border-destructive/40 bg-destructive/5 shrink-0 rounded-lg border px-3 py-2"
        >
          <div className="flex flex-wrap items-center gap-2">
            <AlertTriangle className="size-4 shrink-0 text-red-600 dark:text-red-400" />
            <span className="text-foreground min-w-0 flex-1 text-sm break-words">
              {t(agentSyncErrorKey(indexError))}
            </span>
            <Button variant="outline" size="sm" onClick={refreshIndex} disabled={indexLoading}>
              {t("agent-sync.common.retry")}
            </Button>
          </div>
          {indexErrorDetail && (
            <p className="text-muted-foreground mt-1 font-mono text-xs break-all">
              {indexErrorDetail}
            </p>
          )}
        </section>
      )}

      {indexLoading && index === null ? (
        <div className="short:min-h-56 grid min-h-64 flex-1 grid-cols-1 gap-4 lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)]">
          <div className="bg-card flex flex-col gap-2 rounded-lg border p-3">
            <Skeleton className="h-8 w-full" />
            {[0, 1, 2, 3].map((row) => (
              <Skeleton key={row} className="h-12 w-full" />
            ))}
          </div>
          <div className="bg-card space-y-3 rounded-lg border p-4">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-3/4" />
          </div>
        </div>
      ) : index === null ? (
        indexError === null && renderEmpty()
      ) : index.assets.length === 0 ? (
        <section className="border-border bg-card shadow-soft flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-6 py-10 text-center">
          <p className="text-muted-foreground text-sm">{t("agent-sync.scan.empty")}</p>
          {index.skipped.length > 0 && (
            <p className="text-muted-foreground text-xs">
              {t("agent-sync.decision.skippedCount", { count: index.skipped.length })}
            </p>
          )}
          <Button variant="outline" onClick={() => void runScan()} disabled={scanning}>
            <ScanSearch />
            {t("agent-sync.scan.action")}
          </Button>
        </section>
      ) : (
        <div className="short:min-h-56 grid min-h-64 flex-1 grid-cols-1 gap-4 lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)]">
          <section
            className={cn(
              "bg-card shadow-soft flex min-h-0 flex-col overflow-hidden rounded-lg border",
              detailOpen && "max-lg:hidden"
            )}
          >
            <header className="short:py-1 flex shrink-0 items-center justify-between gap-2 px-3 py-2.5">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold">{t("agent-sync.decision.candidates")}</h2>
                <span className="text-muted-foreground text-xs tabular-nums">
                  {counts.decisions.all}
                </span>
              </div>
              {actionableCount > 0 && (
                <span className="text-muted-foreground text-xs tabular-nums">
                  {t("agent-sync.decision.actionable", { count: actionableCount })}
                </span>
              )}
            </header>

            <div className="border-border short:flex-row short:flex-wrap short:items-center short:py-1 flex shrink-0 flex-col gap-2 border-t px-3 py-2">
              <div className="short:flex-[1_1_9rem] relative min-w-0">
                <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={t("agent-sync.decision.search")}
                  aria-label={t("agent-sync.decision.search")}
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <FilterChip
                  active={decisionFilter === "all"}
                  count={counts.decisions.all}
                  onClick={() => setDecisionFilter("all")}
                >
                  {t("agent-sync.decision.filterAll")}
                </FilterChip>
                <FilterChip
                  active={decisionFilter === "pending"}
                  count={counts.decisions.pending}
                  onClick={() => setDecisionFilter("pending")}
                >
                  {t("agent-sync.decision.pending")}
                </FilterChip>
                <FilterChip
                  active={decisionFilter === "imported"}
                  count={counts.decisions.imported}
                  onClick={() => setDecisionFilter("imported")}
                >
                  {t("agent-sync.decision.imported")}
                </FilterChip>
                <FilterChip
                  active={decisionFilter === "ignore"}
                  count={counts.decisions.ignore}
                  onClick={() => setDecisionFilter("ignore")}
                >
                  {t("agent-sync.decision.ignored")}
                </FilterChip>
              </div>
            </div>

            <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
              {visible.length === 0 ? (
                <div className="flex flex-col items-center gap-3 p-6 text-center">
                  <p className="text-muted-foreground text-sm">
                    {t("agent-sync.decision.noResults")}
                  </p>
                  <Button variant="outline" size="sm" onClick={clearFilters}>
                    {t("agent-sync.decision.clearFilters")}
                  </Button>
                </div>
              ) : (
                <>
                  {pendingVisible.length > 0 && (
                    <div className="bg-muted/30 text-muted-foreground flex items-center justify-between px-3 py-1.5 text-[11px] font-medium tracking-wide uppercase">
                      <span>{t("agent-sync.decision.pendingSection")}</span>
                      <span className="tabular-nums">{pendingVisible.length}</span>
                    </div>
                  )}
                  {pendingVisible.map(renderRow)}
                  {historyVisible.length > 0 && (
                    <div className="bg-muted/30 text-muted-foreground flex items-center justify-between border-t px-3 py-1.5 text-[11px] font-medium tracking-wide uppercase">
                      <span>{t("agent-sync.decision.historySection")}</span>
                      <span className="tabular-nums">{historyVisible.length}</span>
                    </div>
                  )}
                  {historyVisible.map(renderRow)}
                </>
              )}

              {index.skipped.length > 0 && (
                <details className="border-border m-3 rounded-md border text-xs">
                  <summary className="text-muted-foreground cursor-pointer px-3 py-2">
                    {t("agent-sync.decision.skipped")} ({index.skipped.length})
                  </summary>
                  <ul className="border-border divide-border divide-y border-t">
                    {index.skipped.map((entry, position) => (
                      <li
                        key={`${entry}:${position}`}
                        className="text-muted-foreground px-3 py-1.5 font-mono text-[11px] break-all"
                      >
                        {entry}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          </section>

          <WorkspaceInspector key={selectedKey} open={detailOpen} onBack={backToList}>
            {renderInspector()}
          </WorkspaceInspector>
        </div>
      )}

      {preview !== null && (
        <CandidateFilePreviewDialog
          key={preview.key}
          open
          onOpenChange={(open) => {
            if (!open) setPreview(null);
          }}
          title={preview.title}
          loadContent={() =>
            isProject
              ? agentSyncProjectScanCandidateContent(
                  projectId,
                  preview.kind,
                  preview.id,
                  preview.relativePath
                )
              : agentSyncScanCandidateContent(preview.kind, preview.id, preview.relativePath)
          }
          loadDiff={() =>
            isProject
              ? agentSyncProjectScanCandidateDiff(
                  projectId,
                  preview.kind,
                  preview.id,
                  preview.relativePath
                )
              : agentSyncScanCandidateDiff(preview.kind, preview.id, preview.relativePath)
          }
        />
      )}
    </div>
  );
}
