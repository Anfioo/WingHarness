// The asset workspace: one searchable list on the left, one inspector on the
// right. It is the only place a store's assets are listed, so the global tab
// and the project assets tab render the same workbench over different data.
//
// The inspector owns the per-asset actions: publish, abort, install and
// uninstall. The page shell owns the publish and abort dialogs, and installing
// opens the page's install tab with the asset preselected; the uninstall
// dialog lives here because it is scoped to the selection.

import {
  AlertTriangle,
  ArrowLeft,
  Download,
  FileText,
  PackageOpen,
  RefreshCw,
  Search,
  Send,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  agentSyncErrorKey,
  isAgentSyncError,
  type AgentSyncActionError,
  type AssetDetail,
  type AssetKind,
  type AssetSummary,
  type InstallMapEntry,
  type InstallSourceRequest,
  type InstalledTargetState,
} from "@/commands";
import {
  AGENT_IDS,
  AgentChip,
  FilterChip,
  KIND_KEYS,
  KIND_ORDER,
  KindBadge,
  KindIcon,
  PathText,
  SectionLabel,
  StateBadge,
  ToneBadge,
  baseName,
  formatTime,
  type Tone,
} from "@/components/agent-sync/display";
import { AssetFilePreviewDialog } from "@/components/agent-sync/file-preview";
import { UninstallDialog } from "@/components/agent-sync/uninstall-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

/** One store's data, so the workspace never reads a page context directly. */
export type AssetWorkspaceSource = {
  /** Absolute path of the store the file preview reads from. */
  storePath: string;
  assets: {
    data: AssetSummary[] | null;
    loading: boolean;
    error: AgentSyncActionError | null;
    refresh: () => void;
  };
  loadDetail: (kind: AssetKind, id: string) => Promise<AssetDetail>;
  saveSupportedAgents: (kind: AssetKind, id: string, agents: string[]) => Promise<unknown>;
  installedEntries: (kind: AssetKind, id: string) => InstallMapEntry[];
  installedStates: (kind: AssetKind, id: string) => InstalledTargetState[];
  /** Whether any ledger target records the asset, regardless of source. */
  isInstalled: (kind: AssetKind, id: string) => boolean;
  onInstall: (selection: AssetSummary[]) => void;
  /** The source whose targets the uninstall dialog removes. */
  uninstallSource?: InstallSourceRequest | null;
  canUninstall: boolean;
  /** The selected target agents; omitted, no target is marked as removed. */
  installTargets?: string[];
  /** Refreshes whatever the host owns after a write. */
  onChanged?: () => void;
  /** Jumps to the install tab without changing the selection. */
  openInstallTab?: () => void;
};

export type AssetWorkspaceProps = {
  source: AssetWorkspaceSource;
  /** Resolves a project id to its display name; defaults to the id. */
  projectName?: (id: string) => string;
  onPublish: (asset: AssetSummary) => void;
  onAbort: (asset: AssetSummary) => void;
};

type KindFilter = "all" | AssetKind;

const VERIFY_TONES: Record<string, Tone> = {
  ok: "emerald",
  modified: "amber",
  missing: "destructive",
};

function assetKey(kind: AssetKind, id: string): string {
  return `${kind}:${id}`;
}

/** The repository path of one asset file, for the preview dialog. */
function assetRepoPath(kind: AssetKind, id: string, relativePath: string): string {
  if (kind === "mcp") return `mcp/${id}.toml`;
  return `${kind === "skill" ? "skills" : "agents"}/${id}/${relativePath}`;
}

export function AssetWorkspace({
  source,
  projectName: projectNameProp,
  onPublish,
  onAbort,
}: AssetWorkspaceProps) {
  const { t, language } = useAppTranslation();
  const assets = source.assets;
  const projectName = projectNameProp ?? ((id: string) => id);
  const installTargets = source.installTargets;

  // The loader stays in a ref: a host may pass a fresh closure each render,
  // and the detail effect must not refetch just because of that.
  const loadDetailRef = useRef(source.loadDetail);
  loadDetailRef.current = source.loadDetail;

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [detailOpen, setDetailOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const [detail, setDetail] = useState<AssetDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<AgentSyncActionError | null>(null);
  const [detailTicket, setDetailTicket] = useState(0);
  const [supportedDraft, setSupportedDraft] = useState<string[] | null>(null);
  const [savingSupported, setSavingSupported] = useState(false);
  const [supportedError, setSupportedError] = useState<AgentSyncActionError | null>(null);

  const [uninstallOpen, setUninstallOpen] = useState(false);
  const [uninstallEntries, setUninstallEntries] = useState<InstallMapEntry[]>([]);
  const [preview, setPreview] = useState<{ repoPath: string; title: string } | null>(null);

  const allAssets = useMemo(() => assets.data ?? [], [assets.data]);

  const selected = useMemo(() => {
    if (selectedKey === null) return null;
    return allAssets.find((asset) => assetKey(asset.kind, asset.id) === selectedKey) ?? null;
  }, [allAssets, selectedKey]);

  // A fresh load or a removed selection falls back to the first asset.
  useEffect(() => {
    if (allAssets.length === 0) {
      if (selectedKey !== null) setSelectedKey(null);
      return;
    }
    if (
      selectedKey !== null &&
      allAssets.some((asset) => assetKey(asset.kind, asset.id) === selectedKey)
    ) {
      return;
    }
    setSelectedKey(assetKey(allAssets[0].kind, allAssets[0].id));
  }, [allAssets, selectedKey]);

  const counts = useMemo(() => {
    const values: Record<KindFilter, number> = {
      all: allAssets.length,
      skill: 0,
      mcp: 0,
      agent: 0,
    };
    for (const asset of allAssets) values[asset.kind] += 1;
    return values;
  }, [allAssets]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return allAssets
      .filter((asset) => kindFilter === "all" || asset.kind === kindFilter)
      .filter((asset) => {
        if (needle === "") return true;
        return [asset.name, asset.id, asset.description].join(" ").toLowerCase().includes(needle);
      })
      .slice()
      .sort(
        (left, right) =>
          KIND_ORDER.indexOf(left.kind) - KIND_ORDER.indexOf(right.kind) ||
          (left.name || left.id).localeCompare(right.name || right.id)
      );
  }, [allAssets, kindFilter, search]);

  const visibleSelected = useMemo(() => {
    if (selectedKey === null) return null;
    return visible.find((asset) => assetKey(asset.kind, asset.id) === selectedKey) ?? null;
  }, [selectedKey, visible]);

  const clearFilters = () => {
    setSearch("");
    setKindFilter("all");
  };

  const backToList = () => {
    const key = selectedKey;
    setDetailOpen(false);
    window.requestAnimationFrame(() => {
      const row = Array.from(
        listRef.current?.querySelectorAll<HTMLElement>("[data-asset-key]") ?? []
      ).find((element) => element.dataset.assetKey === key);
      row?.focus();
    });
  };

  const selectedKind = selected?.kind ?? null;
  const selectedId = selected?.id ?? null;
  const selectedVersion = selected?.version ?? null;
  const selectedState = selected?.state ?? null;

  useEffect(() => {
    setSupportedDraft(detail?.meta.supportedAgents ?? null);
    setSupportedError(null);
  }, [detail]);

  useEffect(() => {
    if (selectedKind === null || selectedId === null) {
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }

    let disposed = false;
    setDetail((current) =>
      current !== null && current.meta.type === selectedKind && current.meta.id === selectedId
        ? current
        : null
    );
    setDetailLoading(true);
    setDetailError(null);

    loadDetailRef
      .current(selectedKind, selectedId)
      .then((next) => {
        if (!disposed) setDetail(next);
      })
      .catch((cause: unknown) => {
        if (disposed) return;
        console.error("Failed to load the agent-sync asset detail:", cause);
        setDetail(null);
        setDetailError(isAgentSyncError(cause) ? cause.code : "unknown");
      })
      .finally(() => {
        if (!disposed) setDetailLoading(false);
      });

    return () => {
      disposed = true;
    };
  }, [detailTicket, selectedId, selectedKind, selectedState, selectedVersion]);

  const installedEntries =
    selected !== null ? source.installedEntries(selected.kind, selected.id) : [];
  const installedStates =
    selected !== null ? source.installedStates(selected.kind, selected.id) : [];
  // "Installed" is an asset-level fact: any target in the ledger counts, even
  // one belonging to another source or another project's scope.
  const installed = selected !== null && source.isInstalled(selected.kind, selected.id);

  /** Jumps to the install tab with the selected asset prechecked. */
  const installSelected = () => {
    source.onInstall(
      visibleSelected !== null && visibleSelected.state === "ready" ? [visibleSelected] : []
    );
  };

  const openUninstall = () => {
    if (installedEntries.length === 0) return;
    setUninstallEntries(installedEntries);
    setUninstallOpen(true);
  };

  const openPreview = (relativePath: string) => {
    if (visibleSelected === null) return;
    const repoPath = assetRepoPath(visibleSelected.kind, visibleSelected.id, relativePath);
    setPreview({ repoPath, title: baseName(repoPath) });
  };

  const toggleSupported = (agent: string) => {
    setSupportedDraft((previous) => {
      const current = previous ?? [];
      return current.includes(agent)
        ? current.filter((entry) => entry !== agent)
        : [...current, agent].sort();
    });
  };

  const supportedDirty =
    detail !== null &&
    supportedDraft !== null &&
    [...supportedDraft].sort().join(",") !== [...detail.meta.supportedAgents].sort().join(",");

  const saveSupported = async () => {
    if (detail === null || supportedDraft === null) return;
    setSavingSupported(true);
    setSupportedError(null);

    try {
      await source.saveSupportedAgents(detail.meta.type, detail.meta.id, supportedDraft);
      setDetailTicket((ticket) => ticket + 1);
      assets.refresh();
      source.onChanged?.();
    } catch (cause: unknown) {
      console.error("Failed to save the supported agents:", cause);
      setSupportedError(isAgentSyncError(cause) ? cause.code : "unknown");
    } finally {
      setSavingSupported(false);
    }
  };

  const renderDetailSkeleton = () => (
    <div className="space-y-4 px-4 py-4" aria-busy>
      <Skeleton className="h-4 w-40" />
      <Skeleton className="h-3 w-full" />
      <Skeleton className="h-3 w-2/3" />
      <div className="grid grid-cols-2 gap-3 pt-2">
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
      </div>
    </div>
  );

  const uninstallHint = () =>
    source.canUninstall ? null : (
      <p className="text-muted-foreground text-xs">
        {t("agent-sync.projectAssets.uninstallUnavailable")}
      </p>
    );

  const renderInstalled = () => {
    if (!installed) {
      return (
        <div className="space-y-2">
          <p className="text-muted-foreground text-xs">{t("agent-sync.assets.notInstalled")}</p>
          <Button variant="outline" size="sm" onClick={installSelected}>
            <Download />
            {t("agent-sync.install.install")}
          </Button>
          {uninstallHint()}
        </div>
      );
    }

    return (
      <div className="space-y-2">
        {installedStates.length > 0 ? (
          <ul className="border-border divide-border divide-y rounded-md border text-xs">
            {installedStates.map((state) => (
              <li
                key={`${state.assetType}:${state.assetId}:${state.agent}:${state.scope}:${state.projectId}:${state.path}:${state.form}`}
                className="space-y-1 px-3 py-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <AgentChip agent={state.agent} />
                  <span className="text-muted-foreground">
                    {state.scope === "global"
                      ? t("agent-sync.install.scopeGlobalShort")
                      : `${t("agent-sync.install.scopeProjectShort")} · ${projectName(state.projectId)}`}
                  </span>
                  {installTargets !== undefined && !installTargets.includes(state.agent) && (
                    <ToneBadge tone="amber">{t("agent-sync.install.targetRemoved")}</ToneBadge>
                  )}
                  <ToneBadge tone={VERIFY_TONES[state.status] ?? "muted"} className="ml-auto">
                    {t(`agent-sync.install.verify.${state.status}`, {
                      defaultValue: state.status,
                    })}
                  </ToneBadge>
                </div>
                <PathText path={state.path} maxLength={72} copyable />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-xs">
            {t("agent-sync.assets.installedElsewhere")}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={installSelected}>
            <Download />
            {t("agent-sync.install.update")}
          </Button>
          {source.canUninstall && installedEntries.length > 0 && (
            <Button variant="outline" size="sm" onClick={openUninstall}>
              <Trash2 />
              {t("agent-sync.install.uninstall")}
            </Button>
          )}
        </div>
        {uninstallHint()}
      </div>
    );
  };

  const renderInspector = () => {
    if (selected === null) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
          <Search className="text-muted-foreground/60 size-8" />
          <p className="text-muted-foreground text-sm">{t("agent-sync.assets.selectHint")}</p>
        </div>
      );
    }

    if (visibleSelected === null) {
      return (
        <div className="flex h-full min-h-0 flex-col">
          <div className="border-border flex shrink-0 items-center border-b px-3 py-2 lg:hidden">
            <Button variant="ghost" size="sm" onClick={backToList}>
              <ArrowLeft />
              {t("agent-sync.common.backToList")}
            </Button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <Search className="text-muted-foreground/60 size-8" />
            <p className="text-muted-foreground text-sm">
              {t("agent-sync.assets.selectFilteredHint")}
            </p>
            {supportedDirty && (
              <p className="text-muted-foreground text-xs">
                {t("agent-sync.assets.hiddenDraftNote")}
              </p>
            )}
            <Button variant="outline" size="sm" onClick={clearFilters}>
              {t("agent-sync.assets.clearFilters")}
            </Button>
          </div>
        </div>
      );
    }

    const item = visibleSelected;
    const publishDisabled = item.state === "deleted";

    return (
      <>
        <header className="border-border shrink-0 space-y-2 border-b px-4 py-3">
          <div className="flex items-center lg:hidden">
            <Button variant="ghost" size="sm" onClick={backToList}>
              <ArrowLeft />
              {t("agent-sync.common.backToList")}
            </Button>
          </div>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <KindBadge kind={item.kind} />
                <h2 className="min-w-0 text-base font-semibold break-words">
                  {item.name || item.id}
                </h2>
                <StateBadge state={item.state} />
              </div>
              <p className="text-muted-foreground font-mono text-xs break-all">
                {item.id} · v{item.version}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {item.state === "pending" ? (
                <>
                  <Button variant="outline" size="sm" onClick={() => onPublish(item)}>
                    <RefreshCw />
                    {t("agent-sync.common.retry")}
                  </Button>
                  <Button variant="destructive" size="sm" onClick={() => onAbort(item)}>
                    {t("agent-sync.assets.abort")}
                  </Button>
                </>
              ) : (
                <Button size="sm" onClick={() => onPublish(item)} disabled={publishDisabled}>
                  <Send />
                  {t("agent-sync.publish.title")}
                </Button>
              )}
            </div>
          </div>

          {item.description && (
            <p className="text-muted-foreground line-clamp-2 text-sm">{item.description}</p>
          )}
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
          {detailLoading && detail === null ? (
            renderDetailSkeleton()
          ) : detailError !== null ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <AlertTriangle className="size-4 shrink-0 text-red-600 dark:text-red-400" />
              <span className="text-foreground min-w-0 flex-1 break-words">
                {t(agentSyncErrorKey(detailError))}
              </span>
              <Button
                variant="outline"
                size="xs"
                onClick={() => setDetailTicket((ticket) => ticket + 1)}
              >
                {t("agent-sync.common.retry")}
              </Button>
            </div>
          ) : detail !== null ? (
            <>
              <section className="space-y-2">
                <SectionLabel>{t("agent-sync.assets.details")}</SectionLabel>
                <dl className="grid gap-3 text-xs sm:grid-cols-2 xl:grid-cols-4">
                  <div className="space-y-0.5">
                    <dt className="text-muted-foreground">
                      {t("agent-sync.assets.columns.version")}
                    </dt>
                    <dd className="font-mono">{detail.meta.version}</dd>
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <dt className="text-muted-foreground">{t("agent-sync.assets.entry")}</dt>
                    <dd className="truncate font-mono" title={detail.meta.entry ?? undefined}>
                      {detail.meta.entry ?? t("agent-sync.repo.none")}
                    </dd>
                  </div>
                  <div className="space-y-0.5">
                    <dt className="text-muted-foreground">{t("agent-sync.assets.files")}</dt>
                    <dd className="tabular-nums">
                      {t("agent-sync.assets.fileCount", { count: detail.files.length })}
                    </dd>
                  </div>
                  <div className="space-y-0.5">
                    <dt className="text-muted-foreground">
                      {t("agent-sync.assets.columns.updatedAt")}
                    </dt>
                    <dd className="tabular-nums">
                      {detail.recentCommits[0]
                        ? formatTime(detail.recentCommits[0].at, language)
                        : t("agent-sync.repo.none")}
                    </dd>
                  </div>
                </dl>

                {detail.files.length > 0 && (
                  <details className="text-xs">
                    <summary className="text-muted-foreground cursor-pointer">
                      {t("agent-sync.assets.fileList", { count: detail.files.length })}
                    </summary>
                    <ul className="mt-1 space-y-0.5">
                      {detail.files.map((file) => (
                        <li key={file.relativePath}>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <button
                                type="button"
                                title={t("agent-sync.assets.previewHint")}
                                aria-label={t("agent-sync.assets.previewFile", {
                                  path: file.relativePath,
                                })}
                                onClick={() => openPreview(file.relativePath)}
                                className="hover:bg-accent/40 group focus-visible:outline-foreground flex w-full items-center gap-1 rounded px-1 py-0.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2"
                              >
                                <PathText
                                  path={file.relativePath}
                                  maxLength={72}
                                  showTooltip={false}
                                />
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

              {detail.meta.remark && (
                <section className="space-y-1">
                  <SectionLabel>{t("agent-sync.assets.remark")}</SectionLabel>
                  <p className="text-muted-foreground text-xs break-words whitespace-pre-wrap">
                    {detail.meta.remark}
                  </p>
                </section>
              )}

              <section className="space-y-2">
                <SectionLabel>{t("agent-sync.assets.installedTargets")}</SectionLabel>
                {renderInstalled()}
              </section>

              <section className="space-y-2">
                <div className="space-y-0.5">
                  <SectionLabel>{t("agent-sync.assets.supportedAgents")}</SectionLabel>
                  <p className="text-muted-foreground text-xs">
                    {t("agent-sync.assets.supportedAgentsHint")}
                  </p>
                </div>
                <div className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-3">
                  {AGENT_IDS.map((agent) => (
                    <label
                      key={agent}
                      className={cn(
                        "border-border hover:bg-accent/30 flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1 text-xs",
                        savingSupported && "cursor-not-allowed opacity-60"
                      )}
                    >
                      <Checkbox
                        checked={(supportedDraft ?? []).includes(agent)}
                        disabled={savingSupported}
                        onCheckedChange={() => toggleSupported(agent)}
                      />
                      <AgentChip agent={agent} className="border-0 bg-transparent p-0" />
                    </label>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void saveSupported()}
                    disabled={savingSupported || supportedDraft === null || !supportedDirty}
                  >
                    {savingSupported
                      ? t("agent-sync.assets.savingSupportedAgents")
                      : t("agent-sync.assets.saveSupportedAgents")}
                  </Button>
                  {supportedError !== null && (
                    <span className="text-foreground inline-flex items-center gap-1 text-xs">
                      <AlertTriangle className="size-3.5 shrink-0 text-red-600 dark:text-red-400" />
                      <span className="break-words">{t(agentSyncErrorKey(supportedError))}</span>
                    </span>
                  )}
                </div>
              </section>

              <section className="space-y-2">
                <SectionLabel>{t("agent-sync.assets.recentCommits")}</SectionLabel>
                {detail.recentCommits.length === 0 ? (
                  <p className="text-muted-foreground text-xs">
                    {t("agent-sync.assets.noCommits")}
                  </p>
                ) : (
                  <ul className="border-border divide-border divide-y rounded-md border text-xs">
                    {detail.recentCommits.map((commit) => (
                      <li
                        key={commit.hash}
                        className="flex flex-wrap items-baseline gap-2 px-3 py-1.5"
                      >
                        <span className="text-muted-foreground font-mono">
                          {commit.hash.slice(0, 7)}
                        </span>
                        <span className="min-w-0 flex-1 break-words">{commit.message}</span>
                        <span className="text-muted-foreground tabular-nums">
                          {formatTime(commit.at, language)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          ) : null}
        </div>
      </>
    );
  };

  const noAssets =
    !assets.loading && assets.data !== null && assets.error === null && allAssets.length === 0;

  return (
    <>
      {noAssets ? (
        <section className="border-border bg-card shadow-soft flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-12 text-center">
          <span className="bg-muted text-muted-foreground flex size-11 items-center justify-center rounded-full">
            <PackageOpen className="size-5" />
          </span>
          <p className="text-muted-foreground max-w-md text-sm">{t("agent-sync.assets.empty")}</p>
        </section>
      ) : (
        <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)]">
          <section
            className={cn(
              "bg-card shadow-soft flex min-h-0 flex-col overflow-hidden rounded-lg border",
              detailOpen && "max-lg:hidden"
            )}
          >
            <header className="flex shrink-0 items-center justify-between gap-2 px-3 py-2.5">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold">{t("agent-sync.assets.title")}</h2>
                <span className="text-muted-foreground text-xs tabular-nums">{counts.all}</span>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={source.openInstallTab ?? (() => source.onInstall([]))}
              >
                <Download />
                {t("agent-sync.install.install")}
              </Button>
            </header>

            <div className="border-border shrink-0 space-y-2 border-t px-3 py-2">
              <div className="relative">
                <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={t("agent-sync.assets.search")}
                  aria-label={t("agent-sync.assets.search")}
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <FilterChip
                  active={kindFilter === "all"}
                  count={counts.all}
                  onClick={() => setKindFilter("all")}
                >
                  {t("agent-sync.assets.filterAll")}
                </FilterChip>
                {KIND_ORDER.map((kind) => (
                  <FilterChip
                    key={kind}
                    active={kindFilter === kind}
                    count={counts[kind]}
                    onClick={() => setKindFilter(kind)}
                  >
                    {t(KIND_KEYS[kind])}
                  </FilterChip>
                ))}
              </div>
            </div>

            <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
              {assets.loading && assets.data === null ? (
                <div className="space-y-2 p-3">
                  {[0, 1, 2, 3, 4].map((row) => (
                    <div key={row} className="flex items-center gap-2">
                      <Skeleton className="size-8 rounded-md" />
                      <div className="flex-1 space-y-1.5">
                        <Skeleton className="h-3 w-32" />
                        <Skeleton className="h-2.5 w-20" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : assets.error !== null ? (
                <div className="flex flex-wrap items-center gap-2 p-3 text-xs">
                  <AlertTriangle className="size-4 shrink-0 text-red-600 dark:text-red-400" />
                  <span className="text-foreground min-w-0 flex-1 break-words">
                    {t(agentSyncErrorKey(assets.error))}
                  </span>
                  <Button variant="outline" size="xs" onClick={assets.refresh}>
                    {t("agent-sync.common.retry")}
                  </Button>
                </div>
              ) : allAssets.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                  <p className="text-muted-foreground text-sm">{t("agent-sync.assets.empty")}</p>
                </div>
              ) : visible.length === 0 ? (
                <div className="flex flex-col items-center gap-3 p-6 text-center">
                  <p className="text-muted-foreground text-sm">
                    {t("agent-sync.assets.noResults")}
                  </p>
                  <Button variant="outline" size="sm" onClick={clearFilters}>
                    {t("agent-sync.assets.clearFilters")}
                  </Button>
                </div>
              ) : (
                visible.map((asset) => {
                  const key = assetKey(asset.kind, asset.id);
                  const isSelected = key === selectedKey;

                  return (
                    <button
                      key={key}
                      type="button"
                      data-asset-key={key}
                      aria-pressed={isSelected}
                      title={asset.name || asset.id}
                      onClick={() => {
                        setSelectedKey(key);
                        setDetailOpen(true);
                      }}
                      className={cn(
                        "border-border focus-visible:outline-foreground flex w-full items-center gap-2.5 border-b border-l-2 px-3 py-2 text-left transition-colors last:border-b-0 focus-visible:outline-2 focus-visible:-outline-offset-2",
                        isSelected
                          ? "border-l-primary bg-accent/50"
                          : "hover:bg-accent/30 border-l-transparent"
                      )}
                    >
                      <KindIcon kind={asset.kind} />
                      <span className="min-w-0 flex-1 space-y-0.5">
                        <span className="block truncate text-sm font-medium">
                          {asset.name || asset.id}
                        </span>
                        <span className="text-muted-foreground flex min-w-0 items-center gap-1 text-xs">
                          <span className="truncate font-mono">{asset.id}</span>
                          <span aria-hidden>·</span>
                          <span className="shrink-0 font-mono">v{asset.version}</span>
                        </span>
                      </span>
                      <StateBadge state={asset.state} />
                    </button>
                  );
                })
              )}
            </div>
          </section>

          <section
            className={cn(
              "bg-card shadow-soft min-h-0 flex-col overflow-hidden rounded-lg border lg:flex",
              detailOpen ? "flex" : "hidden"
            )}
          >
            {renderInspector()}
          </section>
        </div>
      )}

      <AssetFilePreviewDialog
        open={preview !== null}
        onOpenChange={(open) => {
          if (!open) setPreview(null);
        }}
        storePath={source.storePath}
        repoPath={preview?.repoPath ?? ""}
        title={preview?.title}
      />

      <UninstallDialog
        open={uninstallOpen}
        entries={uninstallEntries}
        source={source.uninstallSource}
        onOpenChange={(open) => {
          setUninstallOpen(open);
          if (!open) {
            setUninstallEntries([]);
            setDetailTicket((ticket) => ticket + 1);
          }
        }}
        onFinished={() => {
          assets.refresh();
          source.onChanged?.();
        }}
      />
    </>
  );
}
