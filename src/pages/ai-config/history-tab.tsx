// The History tab: the store repository's commit graph.
//
// Read-only by design — the tab renders `git log --all --date-order` as nodes
// and branch/merge lanes and offers no checkout, revert or cherry-pick. The
// lane layout is computed locally from the parent lists; no extra command is
// called per row.

import { AlertTriangle, GitBranch, History as HistoryIcon, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  agentSyncErrorKey,
  agentSyncHistory,
  isAgentSyncError,
  type AgentSyncActionError,
  type GraphCommit,
} from "@/commands";
import { ToneBadge, formatTime, type Tone } from "@/components/agent-sync/display";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncPage } from "./context";

const LANE_WIDTH = 14;
const GRAPH_PADDING = 6;
const ROW_HEIGHT = 44;

/** Lane colours; saturated enough to read on both light and dark surfaces. */
const LANE_COLORS = [
  "#3b82f6",
  "#10b981",
  "#f59e0b",
  "#a855f7",
  "#ec4899",
  "#06b6d4",
  "#ef4444",
  "#84cc16",
];

type Lane = {
  /** The commit this lane is waiting to draw. */
  target: string;
  color: string;
};

type Edge = {
  from: number;
  to: number;
  color: string;
  /** A surviving lane is drawn through the whole row; a parent edge ends at the node. */
  through: boolean;
};

type GraphRow = {
  commit: GraphCommit;
  /** The lane column the node sits in. */
  node: number;
  /** Edges from the previous row into the node. */
  incoming: Edge[];
  /** Edges from the node down to its parents. */
  outgoing: Edge[];
  color: string;
  isMerge: boolean;
  isFork: boolean;
};

type GraphLayout = {
  rows: GraphRow[];
  laneCount: number;
};

function laneX(column: number): number {
  return GRAPH_PADDING + column * LANE_WIDTH + LANE_WIDTH / 2;
}

function laneColor(index: number): string {
  return LANE_COLORS[index % LANE_COLORS.length];
}

/** Prefer a colour no active lane is using, so two branches stay distinct. */
function pickColor(lanes: Lane[]): string {
  const used = new Set(lanes.map((lane) => lane.color));
  for (const color of LANE_COLORS) {
    if (!used.has(color)) return color;
  }
  return laneColor(lanes.length);
}

/**
 * Assign every commit a lane and turn the parent edges into row-local paths.
 *
 * A lane is kept alive until the commit it targets is drawn. A merge opens
 * extra lanes for its additional parents; a lane whose target already has one
 * curves into it instead of duplicating the column. The first parent inherits
 * the node's lane and colour, so a branch keeps one colour down its history.
 */
function buildLayout(commits: GraphCommit[]): GraphLayout {
  const children = new Map<string, number>();
  for (const commit of commits) {
    for (const parent of commit.parents) {
      children.set(parent, (children.get(parent) ?? 0) + 1);
    }
  }

  let lanes: Lane[] = [];
  let laneCount = 1;
  const rows: GraphRow[] = [];

  for (const commit of commits) {
    const before = lanes;
    const existing = before.findIndex((lane) => lane.target === commit.hash);
    const node = existing === -1 ? before.length : existing;
    const nodeColor = existing === -1 ? pickColor(before) : before[existing].color;

    const after = before.filter((lane) => lane.target !== commit.hash);
    if (commit.parents.length > 0) {
      const [first, ...rest] = commit.parents;
      const base = Math.min(node, after.length);
      if (!after.some((lane) => lane.target === first)) {
        after.splice(base, 0, { target: first, color: nodeColor });
      }
      let insertAt = base + 1;
      for (const parent of rest) {
        if (!after.some((lane) => lane.target === parent)) {
          after.splice(insertAt, 0, { target: parent, color: pickColor(after) });
          insertAt += 1;
        }
      }
    }

    const incoming: Edge[] = [];
    before.forEach((lane, index) => {
      if (lane.target === commit.hash) {
        incoming.push({ from: index, to: node, color: lane.color, through: false });
        return;
      }
      const to = after.indexOf(lane);
      if (to !== -1) {
        incoming.push({ from: index, to, color: lane.color, through: true });
      }
    });

    const outgoing: Edge[] = [];
    for (const parent of commit.parents) {
      const to = after.findIndex((lane) => lane.target === parent);
      if (to !== -1) {
        outgoing.push({ from: node, to, color: after[to].color, through: false });
      }
    }

    laneCount = Math.max(laneCount, before.length, after.length, node + 1);
    rows.push({
      commit,
      node,
      incoming,
      outgoing,
      color: nodeColor,
      isMerge: commit.parents.length > 1,
      isFork: (children.get(commit.hash) ?? 0) > 1,
    });
    lanes = after;
  }

  return { rows, laneCount };
}

function edgePath(edge: Edge, part: "in" | "out"): string {
  const x1 = laneX(edge.from);
  const x2 = laneX(edge.to);
  const middle = ROW_HEIGHT / 2;
  if (part === "in") {
    if (edge.through) {
      if (x1 === x2) return `M ${x1} 0 V ${ROW_HEIGHT}`;
      return `M ${x1} 0 C ${x1} ${middle}, ${x2} ${middle}, ${x2} ${ROW_HEIGHT}`;
    }
    if (x1 === x2) return `M ${x1} 0 V ${middle}`;
    return `M ${x1} 0 C ${x1} ${ROW_HEIGHT * 0.35}, ${x2} ${ROW_HEIGHT * 0.15}, ${x2} ${middle}`;
  }
  if (x1 === x2) return `M ${x1} ${middle} V ${ROW_HEIGHT}`;
  return `M ${x1} ${middle} C ${x1} ${ROW_HEIGHT * 0.85}, ${x2} ${ROW_HEIGHT * 0.65}, ${x2} ${ROW_HEIGHT}`;
}

function GraphCell({ row, width }: { row: GraphRow; width: number }) {
  const x = laneX(row.node);
  const middle = ROW_HEIGHT / 2;
  return (
    <svg
      width={width}
      height={ROW_HEIGHT}
      viewBox={`0 0 ${width} ${ROW_HEIGHT}`}
      className="shrink-0"
      aria-hidden
    >
      {row.incoming.map((edge, index) => (
        <path
          key={`in-${index}`}
          d={edgePath(edge, "in")}
          fill="none"
          stroke={edge.color}
          strokeWidth={2}
          strokeLinecap="round"
          opacity={0.85}
        />
      ))}
      {row.outgoing.map((edge, index) => (
        <path
          key={`out-${index}`}
          d={edgePath(edge, "out")}
          fill="none"
          stroke={edge.color}
          strokeWidth={2}
          strokeLinecap="round"
          opacity={0.85}
        />
      ))}
      {row.isFork && (
        <circle
          cx={x}
          cy={middle}
          r={8}
          fill="none"
          stroke={row.color}
          strokeWidth={1.5}
          opacity={0.4}
        />
      )}
      {row.isMerge ? (
        <circle
          cx={x}
          cy={middle}
          r={5}
          fill="var(--background)"
          stroke={row.color}
          strokeWidth={2}
        />
      ) : (
        <circle cx={x} cy={middle} r={row.isFork ? 5 : 4} fill={row.color} />
      )}
    </svg>
  );
}

type ParsedRef = {
  label: string;
  tone: Tone;
};

/** `%D` decorations: `HEAD -> main`, `tag: v1.2.3`, `origin/main`, `main`. */
function parseRef(ref: string): ParsedRef {
  if (ref.startsWith("tag: ")) {
    return { label: ref.slice(5), tone: "amber" };
  }
  if (ref.startsWith("HEAD -> ")) {
    return { label: ref.slice(8), tone: "emerald" };
  }
  if (ref.startsWith("origin/")) {
    return { label: ref, tone: "muted" };
  }
  return { label: ref, tone: "sky" };
}

function relativeTime(seconds: number, language: string, justNow: string): string {
  const delta = seconds - Date.now() / 1000;
  if (Math.abs(delta) < 45) return justNow;
  const formatter = new Intl.RelativeTimeFormat(language, { numeric: "auto" });
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 31_536_000],
    ["month", 2_592_000],
    ["week", 604_800],
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
  ];
  for (const [unit, size] of units) {
    if (Math.abs(delta) >= size) {
      return formatter.format(Math.round(delta / size), unit);
    }
  }
  return formatter.format(Math.round(delta), "second");
}

export function HistoryTab() {
  const { t, language } = useAppTranslation();
  const { status, setTab } = useAgentSyncPage();

  const initialized = status.data?.repo.initialized ?? false;
  const repoPath = status.data?.repo.path ?? "";
  const head = status.data?.repo.head ?? "";

  const [ticket, setTicket] = useState(0);
  const [commits, setCommits] = useState<GraphCommit[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<AgentSyncActionError | null>(null);

  useEffect(() => {
    if (!initialized) {
      setCommits(null);
      setError(null);
      setLoading(false);
      return;
    }
    let disposed = false;
    setLoading(true);
    setError(null);
    agentSyncHistory()
      .then((next) => {
        if (!disposed) setCommits(next);
      })
      .catch((cause: unknown) => {
        if (disposed) return;
        console.error("Failed to load the agent-sync history:", cause);
        setError(isAgentSyncError(cause) ? cause.code : "unknown");
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [initialized, repoPath, head, ticket]);

  const layout = useMemo(() => buildLayout(commits ?? []), [commits]);
  const graphWidth = GRAPH_PADDING * 2 + layout.laneCount * LANE_WIDTH;

  const refresh = () => {
    setTicket((value) => value + 1);
    status.refresh();
  };

  const showStatusLoading = status.loading && status.data === null;
  const showStatusError = status.error !== null && status.data === null;

  return (
    <div className="space-y-3">
      <section className="bg-card shadow-soft flex flex-wrap items-start justify-between gap-3 rounded-lg border px-4 py-3">
        <div className="min-w-0 space-y-1">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <HistoryIcon className="size-4" />
            {t("agent-sync.history.title")}
            {commits !== null && (
              <span className="text-muted-foreground text-xs font-normal">
                {t("agent-sync.history.commitCount", { count: commits.length })}
              </span>
            )}
          </h2>
          <p className="text-muted-foreground text-xs">{t("agent-sync.history.description")}</p>
          {commits !== null && commits.length > 0 && (
            <div className="text-muted-foreground flex flex-wrap items-center gap-3 pt-1 text-[11px]">
              <span className="flex items-center gap-1.5">
                <svg width={12} height={12} viewBox="0 0 12 12" aria-hidden>
                  <circle cx={6} cy={6} r={3} fill="var(--muted-foreground)" />
                </svg>
                {t("agent-sync.history.legendCommit")}
              </span>
              <span className="flex items-center gap-1.5">
                <svg width={12} height={12} viewBox="0 0 12 12" aria-hidden>
                  <circle
                    cx={6}
                    cy={6}
                    r={3.5}
                    fill="var(--background)"
                    stroke="var(--muted-foreground)"
                    strokeWidth={1.5}
                  />
                </svg>
                {t("agent-sync.history.legendMerge")}
              </span>
              <span className="flex items-center gap-1.5">
                <svg width={12} height={12} viewBox="0 0 12 12" aria-hidden>
                  <circle
                    cx={6}
                    cy={6}
                    r={5}
                    fill="none"
                    stroke="var(--muted-foreground)"
                    strokeWidth={1}
                    opacity={0.5}
                  />
                  <circle cx={6} cy={6} r={3} fill="var(--muted-foreground)" />
                </svg>
                {t("agent-sync.history.legendFork")}
              </span>
            </div>
          )}
        </div>
        <Button variant="outline" size="sm" onClick={refresh} disabled={loading || status.loading}>
          <RefreshCw className={loading || status.loading ? "animate-spin" : undefined} />
          {loading ? t("agent-sync.loading") : t("agent-sync.refresh")}
        </Button>
      </section>

      {showStatusLoading && (
        <section className="bg-card shadow-soft space-y-3 rounded-lg border p-4">
          {[0, 1, 2, 3, 4].map((row) => (
            <div key={row} className="flex items-center gap-3">
              <Skeleton className="size-3 rounded-full" />
              <Skeleton className="h-3 w-64" />
            </div>
          ))}
        </section>
      )}

      {showStatusError && (
        <section className="border-destructive/40 bg-destructive/5 text-destructive flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm">
          <AlertTriangle className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 break-words">
            {t(agentSyncErrorKey(status.error ?? "unknown"))}
          </span>
          <Button variant="outline" size="sm" onClick={status.refresh} disabled={status.loading}>
            {t("agent-sync.common.retry")}
          </Button>
        </section>
      )}

      {!showStatusLoading && !showStatusError && !initialized && (
        <section className="border-border bg-card shadow-soft flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-12 text-center">
          <span className="bg-muted text-muted-foreground flex size-11 items-center justify-center rounded-full">
            <GitBranch className="size-5" />
          </span>
          <p className="text-muted-foreground max-w-md text-sm">
            {t("agent-sync.history.uninitialized")}
          </p>
          <Button variant="outline" size="sm" onClick={() => setTab("global")}>
            {t("agent-sync.history.openAssets")}
          </Button>
        </section>
      )}

      {initialized && loading && commits === null && (
        <section className="bg-card shadow-soft space-y-3 rounded-lg border p-4">
          <p className="text-muted-foreground text-xs">{t("agent-sync.history.loading")}</p>
          {[0, 1, 2, 3, 4].map((row) => (
            <div key={row} className="flex items-center gap-3">
              <Skeleton className="size-3 rounded-full" />
              <Skeleton className="h-3 w-64" />
            </div>
          ))}
        </section>
      )}

      {initialized && error !== null && !loading && (
        <section className="border-destructive/40 bg-destructive/5 text-destructive flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm">
          <AlertTriangle className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 break-words">
            {t("agent-sync.history.loadFailed")} {t(agentSyncErrorKey(error))}
          </span>
          <Button variant="outline" size="sm" onClick={refresh} disabled={loading}>
            {t("agent-sync.common.retry")}
          </Button>
        </section>
      )}

      {initialized && error === null && commits !== null && commits.length === 0 && (
        <section className="border-border bg-card shadow-soft flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-12 text-center">
          <span className="bg-muted text-muted-foreground flex size-11 items-center justify-center rounded-full">
            <HistoryIcon className="size-5" />
          </span>
          <p className="text-muted-foreground max-w-md text-sm">
            {t("agent-sync.history.emptyRepo")}
          </p>
        </section>
      )}

      {initialized && error === null && commits !== null && commits.length > 0 && (
        <section className="bg-card shadow-soft rounded-lg border p-2">
          {commits.length === 1 && (
            <p className="text-muted-foreground px-2 py-1 text-xs">
              {t("agent-sync.history.singleCommit")}
            </p>
          )}
          <ol className="m-0 list-none p-0">
            {layout.rows.map((row) => (
              <li
                key={row.commit.hash}
                className="hover:bg-accent/30 border-border/60 flex items-stretch gap-2 rounded-md border-b pr-2 last:border-b-0"
              >
                <GraphCell row={row} width={graphWidth} />
                <div className="min-w-0 flex-1 py-1.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    {row.commit.refs.map((ref) => {
                      const parsed = parseRef(ref);
                      return (
                        <ToneBadge key={ref} tone={parsed.tone} className="font-mono">
                          {parsed.label}
                        </ToneBadge>
                      );
                    })}
                    <span className="text-muted-foreground font-mono text-xs">
                      {row.commit.shortHash}
                    </span>
                    <span
                      className="text-muted-foreground ml-auto shrink-0 text-xs"
                      title={formatTime(row.commit.timestamp, language)}
                    >
                      {relativeTime(
                        row.commit.timestamp,
                        language,
                        t("agent-sync.history.justNow")
                      )}
                    </span>
                  </div>
                  <p
                    className="truncate text-sm"
                    title={`${row.commit.subject} — ${row.commit.author}`}
                  >
                    {row.commit.subject || "—"}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
