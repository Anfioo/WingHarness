// The repository asset list: one table grouped by kind, a state badge per row
// and a detail panel with the remark and the recent commits of the selected
// asset. The global tab owns the selection and the dialogs; this component
// only loads the detail through the frozen wrapper.

import { AlertTriangle, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  agentSyncAssetDetail,
  agentSyncErrorKey,
  agentSyncSupportedAgentsSet,
  isAgentSyncError,
  type AgentSyncActionError,
  type AssetDetail,
  type AssetKind,
  type AssetState,
  type AssetSummary,
} from "@/commands";
import { AGENT_IDS } from "@/components/agent-sync/install-targets";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

export type AssetListProps = {
  assets: AssetSummary[] | null;
  loading: boolean;
  error: AgentSyncActionError | null;
  selected: AssetSummary | null;
  /** Bumped after a publish or abort so the detail panel reloads. */
  refreshKey: number;
  onSelect: (asset: AssetSummary) => void;
  onPublish: (asset: AssetSummary) => void;
  onAbort: (asset: AssetSummary) => void;
  onRetry: () => void;
};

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

const COLUMN_COUNT = 6;

function formatTime(value: number, language: string): string {
  if (!value) return "—";
  // The backend reports Unix seconds, not milliseconds.
  try {
    return new Date(value * 1000).toLocaleString(language);
  } catch {
    return new Date(value * 1000).toLocaleString();
  }
}

function StateBadge({ state }: { state: AssetState }) {
  const { t } = useAppTranslation();

  return (
    <Badge variant="outline" className={STATE_CLASSES[state]}>
      {t(STATE_KEYS[state])}
    </Badge>
  );
}

export function AssetList(props: AssetListProps) {
  const { t, language } = useAppTranslation();
  const [detail, setDetail] = useState<AssetDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<AgentSyncActionError | null>(null);
  const [detailTicket, setDetailTicket] = useState(0);
  const [supportedDraft, setSupportedDraft] = useState<string[] | null>(null);
  const [savingSupported, setSavingSupported] = useState(false);
  const [supportedError, setSupportedError] = useState<AgentSyncActionError | null>(null);

  const selectedKind = props.selected?.kind ?? null;
  const selectedId = props.selected?.id ?? null;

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
  }, [selectedKind, selectedId, props.refreshKey, detailTicket]);

  const groups = useMemo(() => {
    const byKind: Record<AssetKind, AssetSummary[]> = { skill: [], mcp: [], agent: [] };
    for (const asset of props.assets ?? []) byKind[asset.kind].push(asset);
    return KIND_ORDER.map((kind) => ({ kind, assets: byKind[kind] }));
  }, [props.assets]);

  const isEmpty =
    props.assets !== null && props.assets.length === 0 && !props.loading && props.error === null;

  const toggleSupported = (agent: string) => {
    setSupportedDraft((previous) => {
      const current = previous ?? [];
      return current.includes(agent)
        ? current.filter((entry) => entry !== agent)
        : [...current, agent].sort();
    });
  };

  const saveSupported = async () => {
    if (detail === null || supportedDraft === null) return;
    setSavingSupported(true);
    setSupportedError(null);

    try {
      await agentSyncSupportedAgentsSet(detail.meta.type, detail.meta.id, supportedDraft);
      setDetailTicket((ticket) => ticket + 1);
      props.onRetry();
    } catch (cause: unknown) {
      console.error("Failed to save the supported agents:", cause);
      setSupportedError(isAgentSyncError(cause) ? cause.code : "unknown");
    } finally {
      setSavingSupported(false);
    }
  };

  const renderDetailActions = () => {
    const asset = props.selected;
    if (!asset) return null;

    if (asset.state === "pending") {
      return (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => props.onPublish(asset)}>
            {t("agent-sync.common.retry")}
          </Button>
          <Button variant="destructive" size="sm" onClick={() => props.onAbort(asset)}>
            {t("agent-sync.assets.abort")}
          </Button>
        </div>
      );
    }

    if (asset.state === "deleted") return null;

    return (
      <Button size="sm" onClick={() => props.onPublish(asset)}>
        {t("agent-sync.publish.title")}
      </Button>
    );
  };

  return (
    <section className="border-border bg-card shadow-soft rounded-lg border">
      <header className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-medium">{t("agent-sync.assets.title")}</h2>
          {props.assets !== null && (
            <span className="text-muted-foreground text-xs tabular-nums">
              {props.assets.length}
            </span>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={props.onRetry}
          disabled={props.loading}
          title={t("agent-sync.common.refresh")}
        >
          <RefreshCw className={props.loading ? "animate-spin" : undefined} />
          {t("agent-sync.common.refresh")}
        </Button>
      </header>

      {props.loading && props.assets === null && (
        <p className="text-muted-foreground px-4 py-8 text-center text-sm">
          {t("agent-sync.assets.loading")}
        </p>
      )}

      {props.error !== null && (
        <div className="border-destructive/40 bg-destructive/5 text-destructive mx-4 mb-3 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm">
          <AlertTriangle className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{t(agentSyncErrorKey(props.error))}</span>
          <Button variant="outline" size="sm" onClick={props.onRetry} disabled={props.loading}>
            <RefreshCw className={props.loading ? "animate-spin" : undefined} />
            {t("agent-sync.common.retry")}
          </Button>
        </div>
      )}

      {isEmpty && (
        <p className="text-muted-foreground px-4 py-8 text-center text-sm">
          {t("agent-sync.assets.empty")}
        </p>
      )}

      {props.assets !== null && props.assets.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-sm">
            <thead>
              <tr className="bg-muted/40 text-muted-foreground text-left text-xs">
                <th className="px-3 py-2 font-medium">{t("agent-sync.assets.columns.name")}</th>
                <th className="px-3 py-2 font-medium">{t("agent-sync.assets.columns.id")}</th>
                <th className="px-3 py-2 font-medium">{t("agent-sync.assets.columns.version")}</th>
                <th className="px-3 py-2 font-medium">{t("agent-sync.assets.columns.state")}</th>
                <th className="px-3 py-2 font-medium">
                  {t("agent-sync.assets.columns.description")}
                </th>
                <th className="px-3 py-2 font-medium">
                  {t("agent-sync.assets.columns.updatedAt")}
                </th>
              </tr>
            </thead>
            {groups.map((group) => {
              if (group.assets.length === 0) return null;

              return (
                <tbody key={group.kind}>
                  <tr className="border-border bg-muted/20 border-t">
                    <td colSpan={COLUMN_COUNT} className="px-3 py-1.5 text-xs font-medium">
                      {t(KIND_KEYS[group.kind])}
                      <span className="text-muted-foreground ml-1.5 font-normal tabular-nums">
                        {group.assets.length}
                      </span>
                    </td>
                  </tr>
                  {group.assets.map((asset) => {
                    const isSelected =
                      props.selected?.kind === asset.kind && props.selected.id === asset.id;

                    return (
                      <tr
                        key={`${asset.kind}:${asset.id}`}
                        className={cn(
                          "border-border hover:bg-muted/20 border-t align-top",
                          isSelected && "bg-muted/50"
                        )}
                      >
                        <td className="px-3 py-2">
                          <button
                            type="button"
                            className="text-left text-sm font-medium break-words hover:underline"
                            aria-pressed={isSelected}
                            onClick={() => props.onSelect(asset)}
                          >
                            {asset.name || asset.id}
                          </button>
                        </td>
                        <td className="text-muted-foreground px-3 py-2 font-mono text-xs break-all">
                          {asset.id}
                        </td>
                        <td className="px-3 py-2 font-mono text-xs tabular-nums">
                          {asset.version}
                        </td>
                        <td className="px-3 py-2">
                          <StateBadge state={asset.state} />
                        </td>
                        <td className="text-muted-foreground max-w-[320px] px-3 py-2 text-xs break-words">
                          {asset.description}
                        </td>
                        <td className="text-muted-foreground px-3 py-2 text-xs whitespace-nowrap">
                          {formatTime(asset.updatedAt, language)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              );
            })}
          </table>
        </div>
      )}

      {props.selected !== null && (
        <div className="border-border border-t px-4 py-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">{t(KIND_KEYS[props.selected.kind])}</Badge>
                <h3 className="text-sm font-medium break-words">
                  {props.selected.name || props.selected.id}
                </h3>
                <StateBadge state={props.selected.state} />
              </div>
              {props.selected.description && (
                <p className="text-muted-foreground text-xs break-words">
                  {props.selected.description}
                </p>
              )}
            </div>
            {renderDetailActions()}
          </div>

          {props.selected.state === "pending" && (
            <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
              {t("agent-sync.assets.pendingHint")}
            </p>
          )}
          {props.selected.state === "deleted" && (
            <p className="text-muted-foreground mt-2 text-xs">
              {t("agent-sync.assets.deletedHint")}
            </p>
          )}

          {detailLoading && (
            <p className="text-muted-foreground mt-3 text-xs">
              {t("agent-sync.assets.detailLoading")}
            </p>
          )}

          {detailError !== null && !detailLoading && (
            <div className="text-destructive mt-3 flex flex-wrap items-center gap-2 text-xs">
              <span>{t(agentSyncErrorKey(detailError))}</span>
              <Button
                variant="outline"
                size="xs"
                onClick={() => setDetailTicket((ticket) => ticket + 1)}
              >
                {t("agent-sync.common.retry")}
              </Button>
            </div>
          )}

          {detail !== null && !detailLoading && (
            <div className="mt-3 space-y-3">
              <dl className="grid gap-3 text-xs sm:grid-cols-2 xl:grid-cols-4">
                <div className="space-y-0.5">
                  <dt className="text-muted-foreground">
                    {t("agent-sync.assets.columns.version")}
                  </dt>
                  <dd className="font-mono">{detail.meta.version}</dd>
                </div>
                <div className="space-y-0.5">
                  <dt className="text-muted-foreground">{t("agent-sync.assets.entry")}</dt>
                  <dd className="font-mono break-all">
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

              <div className="space-y-1">
                <h4 className="text-xs font-medium">{t("agent-sync.assets.remark")}</h4>
                <p className="text-muted-foreground text-xs break-words whitespace-pre-wrap">
                  {detail.meta.remark || t("agent-sync.assets.noRemark")}
                </p>
              </div>

              <div className="space-y-1">
                <h4 className="text-xs font-medium">{t("agent-sync.assets.supportedAgents")}</h4>
                <p className="text-muted-foreground text-xs">
                  {t("agent-sync.assets.supportedAgentsHint")}
                </p>
                <div className="grid gap-1 sm:grid-cols-3">
                  {AGENT_IDS.map((agent) => (
                    <label
                      key={agent}
                      className="border-border flex items-center gap-2 rounded-md border px-2 py-1 text-xs"
                    >
                      <input
                        type="checkbox"
                        className="accent-primary size-4 shrink-0"
                        checked={(supportedDraft ?? []).includes(agent)}
                        disabled={savingSupported}
                        onChange={() => toggleSupported(agent)}
                      />
                      <span className="font-mono break-all">{agent}</span>
                    </label>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void saveSupported()}
                    disabled={savingSupported || supportedDraft === null}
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
              </div>

              <div className="space-y-1">
                <h4 className="text-xs font-medium">{t("agent-sync.assets.recentCommits")}</h4>
                {detail.recentCommits.length === 0 ? (
                  <p className="text-muted-foreground text-xs">
                    {t("agent-sync.assets.noCommits")}
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {detail.recentCommits.map((commit) => (
                      <li
                        key={commit.hash}
                        className="border-border flex flex-wrap items-baseline gap-2 rounded-md border px-3 py-1.5 text-xs"
                      >
                        <span className="font-mono">{commit.hash.slice(0, 7)}</span>
                        <span className="min-w-0 flex-1 break-words">{commit.message}</span>
                        <span className="text-muted-foreground tabular-nums">
                          {formatTime(commit.at, language)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
