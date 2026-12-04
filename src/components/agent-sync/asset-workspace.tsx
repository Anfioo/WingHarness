// The asset workspace: one searchable list on the left, one inspector on the
// right. It is the only place the repository's assets are listed, so the page
// no longer repeats the same set in a table, an install panel and an uninstall
// panel.
//
// The inspector owns the per-asset actions: publish, abort, install and
// uninstall. The page shell owns the publish and abort dialogs; the install and
// uninstall dialogs live here because they are scoped to the selection.

import {
  AlertTriangle,
  Download,
  PackageOpen,
  RefreshCw,
  Search,
  Send,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  agentSyncAssetDetail,
  agentSyncErrorKey,
  agentSyncSupportedAgentsSet,
  isAgentSyncError,
  type AgentSyncActionError,
  type AssetDetail,
  type AssetKind,
  type AssetSummary,
  type InstallMapEntry,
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
  formatTime,
  type Tone,
} from "@/components/agent-sync/display";
import { InstallDialog } from "@/components/agent-sync/install-dialog";
import { UninstallDialog } from "@/components/agent-sync/uninstall-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncPage } from "@/pages/ai-config/context";
import { cn } from "@/lib/utils";

export type AssetWorkspaceProps = {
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

export function AssetWorkspace({ onPublish, onAbort }: AssetWorkspaceProps) {
  const { t, language } = useAppTranslation();
  const { status, assets } = useAgentSyncPage();

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");

  const [detail, setDetail] = useState<AssetDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<AgentSyncActionError | null>(null);
  const [detailTicket, setDetailTicket] = useState(0);
  const [supportedDraft, setSupportedDraft] = useState<string[] | null>(null);
  const [savingSupported, setSavingSupported] = useState(false);
  const [supportedError, setSupportedError] = useState<AgentSyncActionError | null>(null);

  const [installOpen, setInstallOpen] = useState(false);
  const [installSelection, setInstallSelection] = useState<AssetSummary[]>([]);
  const [uninstallOpen, setUninstallOpen] = useState(false);
  const [uninstallEntries, setUninstallEntries] = useState<InstallMapEntry[]>([]);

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

    agentSyncAssetDetail(selectedKind, selectedId)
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

  const installedEntries = useMemo(() => {
    if (selected === null) return [];
    return (status.data?.global.installMap ?? []).filter(
      (entry) => entry.assetType === selected.kind && entry.assetId === selected.id
    );
  }, [selected, status.data]);

  const installedStates = useMemo(() => {
    if (selected === null) return [];
    return (status.data?.installStates ?? []).filter(
      (state) => state.assetType === selected.kind && state.assetId === selected.id
    );
  }, [selected, status.data]);

  const installTargets = status.data?.global.installTargets ?? [];

  const projectName = (id: string) =>
    status.data?.global.projects.find((project) => project.id === id)?.name || id;

  const openInstall = (preselect: boolean) => {
    setInstallSelection(
      preselect && selected !== null && selected.state === "ready" ? [selected] : []
    );
    setInstallOpen(true);
  };

  const openUninstall = () => {
    if (installedEntries.length === 0) return;
    setUninstallEntries(installedEntries);
    setUninstallOpen(true);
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
      await agentSyncSupportedAgentsSet(detail.meta.type, detail.meta.id, supportedDraft);
      setDetailTicket((ticket) => ticket + 1);
      assets.refresh();
      status.refresh();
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

  const renderInstalled = () => {
    if (installedStates.length === 0) {
      return (
        <div className="space-y-2">
          <p className="text-muted-foreground text-xs">{t("agent-sync.assets.notInstalled")}</p>
          <Button variant="outline" size="sm" onClick={() => openInstall(true)}>
            <Download />
            {t("agent-sync.install.install")}
          </Button>
        </div>
      );
    }

    return (
      <div className="space-y-2">
        <ul className="border-border divide-border divide-y rounded-md border text-xs">
          {installedStates.map((state) => (
            <li
              key={`${state.agent}:${state.scope}:${state.projectId}:${state.path}`}
              className="space-y-1 px-3 py-2"
            >
              <div className="flex flex-wrap items-center gap-2">
                <AgentChip agent={state.agent} />
                <span className="text-muted-foreground">
                  {state.scope === "global"
                    ? t("agent-sync.install.scopeGlobalShort")
                    : `${t("agent-sync.install.scopeProjectShort")} · ${projectName(state.projectId)}`}
                </span>
                {!installTargets.includes(state.agent) && (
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
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => openInstall(true)}>
            <Download />
            {t("agent-sync.install.install")}
          </Button>
          {installedEntries.length > 0 && (
            <Button variant="outline" size="sm" onClick={openUninstall}>
              <Trash2 />
              {t("agent-sync.install.uninstall")}
            </Button>
          )}
        </div>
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

    const publishDisabled = selected.state === "deleted";

    return (
      <>
        <header className="border-border shrink-0 space-y-2 border-b px-4 py-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <KindBadge kind={selected.kind} />
                <h2 className="min-w-0 truncate text-base font-semibold">
                  {selected.name || selected.id}
                </h2>
                <StateBadge state={selected.state} />
              </div>
              <p className="text-muted-foreground truncate font-mono text-xs">
                {selected.id} · v{selected.version}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selected.state === "pending" ? (
                <>
                  <Button variant="outline" size="sm" onClick={() => onPublish(selected)}>
                    <RefreshCw />
                    {t("agent-sync.common.retry")}
                  </Button>
                  <Button variant="destructive" size="sm" onClick={() => onAbort(selected)}>
                    {t("agent-sync.assets.abort")}
                  </Button>
                </>
              ) : (
                <Button size="sm" onClick={() => onPublish(selected)} disabled={publishDisabled}>
                  <Send />
                  {t("agent-sync.publish.title")}
                </Button>
              )}
            </div>
          </div>

          {selected.description && (
            <p className="text-muted-foreground line-clamp-2 text-sm">{selected.description}</p>
          )}
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
          {detailLoading && detail === null ? (
            renderDetailSkeleton()
          ) : detailError !== null ? (
            <div className="text-destructive flex flex-wrap items-center gap-2 text-xs">
              <AlertTriangle className="size-4" />
              <span>{t(agentSyncErrorKey(detailError))}</span>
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
                    <dd className="truncate font-mono">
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
                    <dd className="tabular-nums">{formatTime(detail.meta.updatedAt, language)}</dd>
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
                          <PathText path={file.relativePath} maxLength={72} copyable />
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
                    <span className="text-destructive text-xs">
                      {t(agentSyncErrorKey(supportedError))}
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
        <div className="grid min-h-0 flex-1 grid-rows-2 gap-4 lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)] lg:grid-rows-1">
          <section className="bg-card shadow-soft flex min-h-0 flex-col overflow-hidden rounded-lg border">
            <header className="flex shrink-0 items-center justify-between gap-2 px-3 py-2.5">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold">{t("agent-sync.assets.title")}</h2>
                <span className="text-muted-foreground text-xs tabular-nums">{counts.all}</span>
              </div>
              <Button variant="outline" size="sm" onClick={() => openInstall(false)}>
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

            <div className="min-h-0 flex-1 overflow-y-auto">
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
                <div className="text-destructive flex flex-wrap items-center gap-2 p-3 text-xs">
                  <AlertTriangle className="size-4" />
                  <span className="min-w-0 flex-1">{t(agentSyncErrorKey(assets.error))}</span>
                  <Button variant="outline" size="xs" onClick={assets.refresh}>
                    {t("agent-sync.common.retry")}
                  </Button>
                </div>
              ) : allAssets.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                  <p className="text-muted-foreground text-sm">{t("agent-sync.assets.empty")}</p>
                </div>
              ) : visible.length === 0 ? (
                <p className="text-muted-foreground p-6 text-center text-sm">
                  {t("agent-sync.assets.noResults")}
                </p>
              ) : (
                visible.map((asset) => {
                  const key = assetKey(asset.kind, asset.id);
                  const isSelected = key === selectedKey;

                  return (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => setSelectedKey(key)}
                      className={cn(
                        "border-border flex w-full items-center gap-2.5 border-b border-l-2 px-3 py-2 text-left transition-colors last:border-b-0",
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

          <section className="bg-card shadow-soft flex min-h-0 flex-col overflow-hidden rounded-lg border">
            {renderInspector()}
          </section>
        </div>
      )}

      <InstallDialog
        open={installOpen}
        onOpenChange={setInstallOpen}
        initialSelection={installSelection}
      />

      <UninstallDialog
        open={uninstallOpen}
        entries={uninstallEntries}
        onOpenChange={(open) => {
          setUninstallOpen(open);
          if (!open) {
            setUninstallEntries([]);
            setDetailTicket((ticket) => ticket + 1);
          }
        }}
        onFinished={() => {
          assets.refresh();
          status.refresh();
        }}
      />
    </>
  );
}
