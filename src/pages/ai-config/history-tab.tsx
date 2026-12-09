// The History tab: the store repository's commit history in three views.
//
// "Asset flow" (the default) parses every commit subject and groups the
// commits by asset. Each row is one asset's lifecycle; arcs connect a metadata
// commit to the publish it produced, and a fork or merge to the source version
// it came from — the corresponding nodes, not just the git parent chain.
//
// "Branch map" is the horizontal project map: one ribbon per branch, a fork
// grows out of its parent ribbon and a merge joins one ribbon back into
// another.
//
// "Git graph" is the classic vertical lane view, kept for reading a long
// linear history row by row.
//
// Read-only by design: no view offers checkout, revert or cherry-pick.

import { AlertTriangle, GitBranch, History as HistoryIcon, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  agentSyncErrorKey,
  agentSyncHistory,
  isAgentSyncError,
  type AgentSyncActionError,
  type AssetKind,
  type GraphCommit,
} from "@/commands";
import { KindBadge, ToneBadge, formatTime, type Tone } from "@/components/agent-sync/display";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { useAgentSyncPage } from "./context";

const LANE_WIDTH = 14;
const GRAPH_PADDING = 6;
const ROW_HEIGHT = 44;

/** Lane and ribbon colours; saturated enough for both light and dark themes. */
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

function laneColor(index: number): string {
  return LANE_COLORS[index % LANE_COLORS.length];
}

// ---------------------------------------------------------------------------
// Commit subject parsing
// ---------------------------------------------------------------------------

type ParsedCommit =
  | { type: "initStore" }
  | { type: "initProject"; project: string }
  | { type: "meta"; kind: string; id: string; change: "bump"; from: string; to: string }
  | { type: "meta"; kind: string; id: string; change: "agents"; agents: string }
  | { type: "meta"; kind: string; id: string; change: "base"; version: string }
  | { type: "publish"; kind: string; id: string; action: string; version: string }
  | { type: "fork"; kind: string; id: string; source: string; version: string }
  | { type: "merge"; kind: string; id: string; source: string; version: string }
  | { type: "other" };

/**
 * The engine writes one of a handful of subjects:
 *
 * - `chore: initialize agent-sync store`
 * - `chore: initialize project store <id>`
 * - `meta(<kind>/<id>): v<old> -> v<new>`
 * - `meta(<kind>/<id>): supported agents: …`
 * - `meta(<kind>/<id>): base v<version>`
 * - `<kind>(<id>): <action> (v<version>)`
 * - `fork[<source>](<kind>/<id>): v<version>`
 * - `merge[<source>](<kind>/<id>): v<version>`
 */
function parseCommitSubject(subject: string): ParsedCommit {
  if (subject === "chore: initialize agent-sync store") return { type: "initStore" };
  const initProject = subject.match(/^chore: initialize project store (.+)$/);
  if (initProject) return { type: "initProject", project: initProject[1] };

  const transfer = subject.match(/^(fork|merge)\[([^\]]+)\]\(([^/)]+)\/([^)]+)\):\s*v(.+)$/);
  if (transfer) {
    return {
      type: transfer[1] as "fork" | "merge",
      source: transfer[2],
      kind: transfer[3],
      id: transfer[4],
      version: transfer[5],
    };
  }

  const meta = subject.match(/^meta\(([^/)]+)\/([^)]+)\):\s*(.*)$/);
  if (meta) {
    const kind = meta[1];
    const id = meta[2];
    const rest = meta[3];
    const bump = rest.match(/^v(\S+) -> v(\S+)$/);
    if (bump) return { type: "meta", kind, id, change: "bump", from: bump[1], to: bump[2] };
    const agents = rest.match(/^supported agents:\s*(.*)$/);
    if (agents) return { type: "meta", kind, id, change: "agents", agents: agents[1] };
    const base = rest.match(/^base v(\S+)$/);
    if (base) return { type: "meta", kind, id, change: "base", version: base[1] };
    return { type: "other" };
  }

  const asset = subject.match(/^(skill|mcp|agent)\(([^)]+)\):\s*(.*?)\s*\(v([^)]+)\)$/);
  if (asset) {
    return { type: "publish", kind: asset[1], id: asset[2], action: asset[3], version: asset[4] };
  }

  return { type: "other" };
}

function parsedAsset(parsed: ParsedCommit): { kind: string; id: string } | null {
  switch (parsed.type) {
    case "meta":
    case "publish":
    case "fork":
    case "merge":
      return { kind: parsed.kind, id: parsed.id };
    default:
      return null;
  }
}

const ACTION_KEYS: Record<ParsedCommit["type"], string> = {
  initStore: "agent-sync.history.actionInit",
  initProject: "agent-sync.history.actionInit",
  meta: "agent-sync.history.actionMeta",
  publish: "agent-sync.history.actionPublish",
  fork: "agent-sync.history.actionFork",
  merge: "agent-sync.history.actionMerge",
  other: "agent-sync.history.actionCommit",
};

function parsedDescription(parsed: ParsedCommit): {
  key: string;
  values?: Record<string, string>;
} {
  switch (parsed.type) {
    case "initStore":
      return { key: "agent-sync.history.parsedInitStore" };
    case "initProject":
      return { key: "agent-sync.history.parsedInitProject", values: { project: parsed.project } };
    case "meta":
      if (parsed.change === "bump") {
        return {
          key: "agent-sync.history.parsedMetaBump",
          values: { from: `v${parsed.from}`, to: `v${parsed.to}` },
        };
      }
      if (parsed.change === "agents") {
        return { key: "agent-sync.history.parsedMetaAgents", values: { agents: parsed.agents } };
      }
      return {
        key: "agent-sync.history.parsedMetaBase",
        values: { version: `v${parsed.version}` },
      };
    case "publish":
      return {
        key: "agent-sync.history.parsedPublish",
        values: { action: parsed.action, version: `v${parsed.version}` },
      };
    case "fork":
      return {
        key: "agent-sync.history.parsedFork",
        values: { source: parsed.source, version: `v${parsed.version}` },
      };
    case "merge":
      return {
        key: "agent-sync.history.parsedMerge",
        values: { source: parsed.source, version: `v${parsed.version}` },
      };
    default:
      return { key: "agent-sync.history.parsedOther" };
  }
}

// ---------------------------------------------------------------------------
// Git graph (vertical lanes)
// ---------------------------------------------------------------------------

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
function buildGraphLayout(commits: GraphCommit[]): GraphLayout {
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

// ---------------------------------------------------------------------------
// Branch map (horizontal ribbons)
// ---------------------------------------------------------------------------

const MAP_X_GAP = 52;
const MAP_LANE_HEIGHT = 68;
const MAP_GUTTER = 184;
const MAP_TOP = 72;
const MAP_RIGHT = 120;

type MapRefKind = "head" | "branch" | "remote" | "tag";

type MapRef = {
  kind: MapRefKind;
  name: string;
};

/** `%D` decorations: `HEAD -> main`, `tag: v1.2.3`, `origin/main`, `main`. */
function parseMapRef(ref: string): MapRef {
  if (ref.startsWith("tag: ")) return { kind: "tag", name: ref.slice(5) };
  if (ref.startsWith("HEAD -> ")) return { kind: "head", name: ref.slice(8) };
  if (ref === "HEAD") return { kind: "head", name: "HEAD" };
  if (ref.startsWith("origin/")) return { kind: "remote", name: ref };
  return { kind: "branch", name: ref };
}

type MapLine = {
  key: string;
  label: string;
  kind: "head" | "branch" | "remote" | "detached";
  color: string;
  /** Commit hashes on the first-parent chain, newest first. */
  commits: string[];
};

type MapNode = {
  commit: GraphCommit;
  x: number;
  y: number;
  line: number;
  color: string;
  isMerge: boolean;
  isFork: boolean;
  refs: MapRef[];
};

type MapEdge = {
  from: string;
  to: string;
  color: string;
  kind: "fork" | "merge";
};

type MapLayout = {
  lines: MapLine[];
  nodes: MapNode[];
  edges: MapEdge[];
  nodeByHash: Map<string, MapNode>;
  width: number;
  height: number;
  stats: {
    branches: number;
    tags: number;
    merges: number;
    forks: number;
  };
};

/**
 * Name an undecorated line from the asset-style commit subjects the store
 * uses (`fork[mabangcode](mcp/mysql-wms): v0.0.1`); fall back to the hash.
 */
function lineLabelFromCommit(commit: GraphCommit): string {
  const match = commit.subject.match(/^([^:]{3,48}):\s/);
  if (match && /[[(]/.test(match[1])) return match[1];
  return commit.shortHash;
}

/**
 * Build the branch map.
 *
 * Lines are first-parent chains, seeded from HEAD, every local branch, every
 * remote branch and every undecorated tip, in that order. A line stops at the
 * first commit another line already owns, which is exactly the point where it
 * grew out of that line — the map draws a curve there. Any commit still
 * unclaimed afterwards (the undecorated side of a merge) starts a detached
 * line, so no commit is ever missing from the map.
 */
function buildMap(commits: GraphCommit[]): MapLayout {
  const total = commits.length;
  const byHash = new Map(commits.map((commit) => [commit.hash, commit]));
  const order = new Map<string, number>();
  commits.forEach((commit, index) => order.set(commit.hash, total - 1 - index));

  const children = new Map<string, string[]>();
  for (const commit of commits) {
    for (const parent of commit.parents) {
      if (!byHash.has(parent)) continue;
      const list = children.get(parent) ?? [];
      list.push(commit.hash);
      children.set(parent, list);
    }
  }

  const refsByHash = new Map<string, MapRef[]>();
  for (const commit of commits) {
    const refs: MapRef[] = [];
    const seen = new Set<string>();
    for (const raw of commit.refs) {
      const parsed = parseMapRef(raw);
      const key = `${parsed.kind}:${parsed.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push(parsed);
    }
    if (refs.length > 0) refsByHash.set(commit.hash, refs);
  }

  type Start = { hash: string; label: string; kind: MapLine["kind"] };
  const starts: Start[] = [];
  const seenStarts = new Set<string>();
  const pushStart = (hash: string, label: string, kind: MapLine["kind"]) => {
    if (!byHash.has(hash)) return;
    const key = `${kind}:${label}:${hash}`;
    if (seenStarts.has(key)) return;
    seenStarts.add(key);
    starts.push({ hash, label, kind });
  };

  for (const [hash, refs] of refsByHash) {
    const head = refs.find((ref) => ref.kind === "head");
    if (head) {
      pushStart(hash, head.name, "head");
      break;
    }
  }
  for (const [hash, refs] of refsByHash) {
    for (const ref of refs) {
      if (ref.kind === "branch") pushStart(hash, ref.name, "branch");
    }
  }
  for (const [hash, refs] of refsByHash) {
    for (const ref of refs) {
      if (ref.kind === "remote") pushStart(hash, ref.name, "remote");
    }
  }
  for (const commit of commits) {
    if (!children.has(commit.hash)) {
      pushStart(commit.hash, lineLabelFromCommit(commit), "detached");
    }
  }
  if (starts.length === 0 && commits.length > 0) {
    pushStart(commits[0].hash, lineLabelFromCommit(commits[0]), "detached");
  }

  const claimed = new Map<string, number>();
  const lines: MapLine[] = [];
  const trace = (start: Start) => {
    if (claimed.has(start.hash)) return;
    const lineIndex = lines.length;
    const chain: string[] = [];
    let current: string | undefined = start.hash;
    while (current !== undefined && !claimed.has(current)) {
      claimed.set(current, lineIndex);
      chain.push(current);
      current = byHash.get(current)?.parents[0];
    }
    lines.push({
      key: `line-${lineIndex}`,
      label: start.label,
      kind: start.kind,
      color: laneColor(lineIndex),
      commits: chain,
    });
  };

  for (const start of starts) trace(start);
  for (const commit of commits) {
    if (!claimed.has(commit.hash)) {
      trace({ hash: commit.hash, label: lineLabelFromCommit(commit), kind: "detached" });
    }
  }

  const xOf = (hash: string) => MAP_GUTTER + (order.get(hash) ?? 0) * MAP_X_GAP;
  const yOf = (line: number) => MAP_TOP + line * MAP_LANE_HEIGHT;

  const nodes: MapNode[] = commits.map((commit) => {
    const line = claimed.get(commit.hash) ?? 0;
    return {
      commit,
      x: xOf(commit.hash),
      y: yOf(line),
      line,
      color: lines[line]?.color ?? laneColor(line),
      isMerge: commit.parents.length > 1,
      isFork: (children.get(commit.hash)?.length ?? 0) > 1,
      refs: refsByHash.get(commit.hash) ?? [],
    };
  });
  const nodeByHash = new Map(nodes.map((node) => [node.commit.hash, node]));

  const edges: MapEdge[] = [];
  for (const commit of commits) {
    const childLine = claimed.get(commit.hash) ?? 0;
    const isMerge = commit.parents.length > 1;
    for (const parent of commit.parents) {
      const parentLine = claimed.get(parent);
      if (parentLine === undefined || parentLine === childLine) continue;
      edges.push({
        from: parent,
        to: commit.hash,
        // A fork takes the colour of the branch that grows out; a merge takes
        // the colour of the branch that flows in.
        color: isMerge ? laneColor(parentLine) : laneColor(childLine),
        kind: isMerge ? "merge" : "fork",
      });
    }
  }

  let tagCount = 0;
  for (const refs of refsByHash.values()) {
    tagCount += refs.filter((ref) => ref.kind === "tag").length;
  }

  return {
    lines,
    nodes,
    edges,
    nodeByHash,
    width: MAP_GUTTER + Math.max(total - 1, 0) * MAP_X_GAP + MAP_RIGHT,
    height: MAP_TOP + lines.length * MAP_LANE_HEIGHT + 24,
    stats: {
      branches: lines.filter((line) => line.kind === "head" || line.kind === "branch").length,
      tags: tagCount,
      merges: commits.filter((commit) => commit.parents.length > 1).length,
      forks: commits.filter((commit) => (children.get(commit.hash)?.length ?? 0) > 1).length,
    },
  };
}

const LINE_KIND_KEYS: Record<MapLine["kind"], string> = {
  head: "agent-sync.history.kindHead",
  branch: "agent-sync.history.kindBranch",
  remote: "agent-sync.history.kindRemote",
  detached: "agent-sync.history.kindDetached",
};

// ---------------------------------------------------------------------------
// Asset flow (semantic lifecycle rows)
// ---------------------------------------------------------------------------

const FLOW_X_GAP = 156;
const FLOW_ROW_HEIGHT = 112;
const FLOW_GUTTER = 208;
const FLOW_TOP = 32;
const FLOW_RIGHT = 120;
const FLOW_CARD_WIDTH = 128;
const FLOW_CARD_HEIGHT = 52;

type FlowNode = {
  commit: GraphCommit;
  parsed: ParsedCommit;
  x: number;
  y: number;
  color: string;
  branchLabel: string;
  branchKind: MapLine["kind"];
};

type FlowRow = {
  key: string;
  kind: "asset" | "repo" | "other";
  assetKind: string | null;
  label: string;
  nodes: FlowNode[];
};

type FlowEdge = {
  key: string;
  from: string;
  to: string;
  kind: "version" | "fork" | "merge";
  label: string;
  color: string;
};

type FlowLayout = {
  rows: FlowRow[];
  edges: FlowEdge[];
  nodeByHash: Map<string, FlowNode>;
  width: number;
  height: number;
  stats: {
    assets: number;
    links: number;
  };
};

function branchMatches(node: FlowNode, source: string): boolean {
  if (source === "main") {
    return node.branchKind === "head" || node.branchLabel === "main";
  }
  return node.branchLabel === source;
}

/**
 * Group commits by asset and connect the nodes that correspond:
 *
 * - a metadata bump or base commit → the publish of that version;
 * - a fork or merge → the source branch's publish of the same version.
 *
 * The result is one row per asset, ordered by the asset's latest activity,
 * plus a repository-setup row and a row for subjects the parser does not know.
 */
function buildFlow(commits: GraphCommit[], map: MapLayout): FlowLayout {
  const total = commits.length;
  const order = new Map<string, number>();
  commits.forEach((commit, index) => order.set(commit.hash, total - 1 - index));

  const groups = new Map<string, FlowRow>();
  for (const commit of commits) {
    const parsed = parseCommitSubject(commit.subject);
    const asset = parsedAsset(parsed);
    let key: string;
    let kind: FlowRow["kind"];
    let assetKind: string | null = null;
    let label: string;
    if (asset) {
      key = `asset:${asset.kind}/${asset.id}`;
      kind = "asset";
      assetKind = asset.kind;
      label = asset.id;
    } else if (parsed.type === "initStore" || parsed.type === "initProject") {
      key = "repo";
      kind = "repo";
      label = "";
    } else {
      key = "other";
      kind = "other";
      label = "";
    }

    const mapNode = map.nodeByHash.get(commit.hash);
    const line = mapNode ? map.lines[mapNode.line] : undefined;
    const row = groups.get(key) ?? ({ key, kind, assetKind, label, nodes: [] } satisfies FlowRow);
    row.nodes.push({
      commit,
      parsed,
      x: 0,
      y: 0,
      color: line?.color ?? laneColor(0),
      branchLabel: line?.label ?? "",
      branchKind: line?.kind ?? "detached",
    });
    groups.set(key, row);
  }

  const rows = [...groups.values()].filter((row) => row.nodes.length > 0);
  for (const row of rows) {
    row.nodes.sort((left, right) => {
      if (left.commit.timestamp !== right.commit.timestamp) {
        return left.commit.timestamp - right.commit.timestamp;
      }
      return (order.get(left.commit.hash) ?? 0) - (order.get(right.commit.hash) ?? 0);
    });
  }
  const latest = (row: FlowRow) =>
    row.nodes.reduce((max, node) => Math.max(max, node.commit.timestamp), 0);
  rows.sort((left, right) => {
    if (left.kind !== right.kind) {
      const rank = { asset: 0, repo: 1, other: 2 } as const;
      return rank[left.kind] - rank[right.kind];
    }
    return latest(right) - latest(left);
  });

  rows.forEach((row, rowIndex) => {
    const y = FLOW_TOP + rowIndex * FLOW_ROW_HEIGHT + FLOW_ROW_HEIGHT / 2;
    row.nodes.forEach((node, nodeIndex) => {
      node.x = FLOW_GUTTER + nodeIndex * FLOW_X_GAP;
      node.y = y;
    });
  });

  const nodeByHash = new Map<string, FlowNode>();
  for (const row of rows) {
    for (const node of row.nodes) nodeByHash.set(node.commit.hash, node);
  }

  const edges: FlowEdge[] = [];
  const seen = new Set<string>();
  const pushEdge = (from: FlowNode, to: FlowNode, kind: FlowEdge["kind"], label: string) => {
    const key = `${from.commit.hash}|${to.commit.hash}|${kind}`;
    if (seen.has(key) || from.commit.hash === to.commit.hash) return;
    seen.add(key);
    edges.push({ key, from: from.commit.hash, to: to.commit.hash, kind, label, color: to.color });
  };

  for (const row of rows) {
    if (row.kind !== "asset") continue;
    const publishes = row.nodes.filter(
      (node): node is FlowNode & { parsed: Extract<ParsedCommit, { type: "publish" }> } =>
        node.parsed.type === "publish"
    );
    const sourcePublish = (version: string, source: string): FlowNode | null => {
      const candidates = publishes.filter((node) => node.parsed.version === version);
      const matching = candidates.filter((node) => branchMatches(node, source));
      if (matching.length > 0) return matching[matching.length - 1];
      return candidates.length > 0 ? candidates[candidates.length - 1] : null;
    };

    row.nodes.forEach((node, index) => {
      const parsed = node.parsed;
      if (parsed.type === "meta") {
        if (parsed.change === "bump") {
          const target =
            publishes.find(
              (candidate) =>
                candidate.parsed.version === parsed.to &&
                candidate.branchLabel === node.branchLabel &&
                candidate.commit.timestamp >= node.commit.timestamp
            ) ??
            publishes.find(
              (candidate) =>
                candidate.parsed.version === parsed.to &&
                candidate.commit.timestamp >= node.commit.timestamp
            ) ??
            sourcePublish(parsed.to, "main");
          if (target) pushEdge(node, target, "version", `v${parsed.to}`);
        } else if (parsed.change === "base") {
          const target = sourcePublish(parsed.version, "main");
          if (target) pushEdge(node, target, "version", `v${parsed.version}`);
        } else if (index > 0) {
          pushEdge(row.nodes[index - 1], node, "version", "");
        }
      } else if (parsed.type === "fork" || parsed.type === "merge") {
        const target = sourcePublish(parsed.version, parsed.source);
        if (target) pushEdge(target, node, parsed.type, parsed.source);
      }
    });
  }

  let width = FLOW_GUTTER + FLOW_RIGHT;
  for (const row of rows) {
    const last = row.nodes[row.nodes.length - 1];
    if (last) width = Math.max(width, last.x + FLOW_RIGHT);
  }

  return {
    rows,
    edges,
    nodeByHash,
    width,
    height: FLOW_TOP + rows.length * FLOW_ROW_HEIGHT + 24,
    stats: {
      assets: rows.filter((row) => row.kind === "asset").length,
      links: edges.length,
    },
  };
}

function flowCardText(node: FlowNode): string {
  const parsed = node.parsed;
  switch (parsed.type) {
    case "meta":
      if (parsed.change === "bump") return `${parsed.from} → ${parsed.to}`;
      if (parsed.change === "base") return `v${parsed.version}`;
      return parsed.agents;
    case "publish":
    case "fork":
    case "merge":
      return `v${parsed.version}`;
    case "initProject":
      return parsed.project;
    case "initStore":
      return node.commit.shortHash;
    default:
      return node.commit.subject;
  }
}

function AssetFlow({ commits, language }: { commits: GraphCommit[]; language: string }) {
  const { t } = useAppTranslation();
  const map = useMemo(() => buildMap(commits), [commits]);
  const layout = useMemo(() => buildFlow(commits, map), [commits, map]);
  const [selected, setSelected] = useState<string | null>(null);
  const selectedNode = selected === null ? null : (layout.nodeByHash.get(selected) ?? null);

  return (
    <div className="space-y-2">
      <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
        <span>{t("agent-sync.history.flowAssets", { count: layout.stats.assets })}</span>
        <span>{t("agent-sync.history.flowLinks", { count: layout.stats.links })}</span>
        <span className="w-full sm:w-auto sm:flex-1">{t("agent-sync.history.flowHint")}</span>
      </div>

      <section className="bg-card shadow-soft rounded-lg border p-2">
        <div className="overflow-x-auto">
          <div className="relative" style={{ width: layout.width, height: layout.height }}>
            <svg
              width={layout.width}
              height={layout.height}
              className="absolute inset-0"
              aria-hidden
            >
              {layout.rows.map((row) => {
                const first = row.nodes[0];
                const last = row.nodes[row.nodes.length - 1];
                if (!first || !last || first === last) return null;
                return (
                  <line
                    key={`life-${row.key}`}
                    x1={first.x}
                    x2={last.x}
                    y1={first.y}
                    y2={first.y}
                    stroke="var(--border)"
                    strokeWidth={1}
                    strokeDasharray="4 6"
                    opacity={0.7}
                  />
                );
              })}

              {layout.edges.map((edge) => {
                const from = layout.nodeByHash.get(edge.from);
                const to = layout.nodeByHash.get(edge.to);
                if (!from || !to) return null;
                const top = from.y - FLOW_CARD_HEIGHT / 2 - 6;
                const apex = Math.max(14, top - 46);
                const middle = (from.x + to.x) / 2;
                const path = `M ${from.x} ${top} C ${from.x} ${apex}, ${to.x} ${apex}, ${to.x} ${top}`;
                return (
                  <g key={edge.key}>
                    <path
                      d={path}
                      fill="none"
                      stroke={edge.color}
                      strokeWidth={edge.kind === "version" ? 1.5 : 2}
                      strokeDasharray={
                        edge.kind === "version" ? "2 4" : edge.kind === "merge" ? "5 4" : undefined
                      }
                      opacity={edge.kind === "version" ? 0.55 : 0.8}
                    />
                    {edge.label !== "" && (
                      <text
                        x={middle}
                        y={apex - 4}
                        textAnchor="middle"
                        fontSize={10}
                        fill="var(--muted-foreground)"
                      >
                        {edge.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>

            {layout.rows.map((row, rowIndex) => {
              const y = FLOW_TOP + rowIndex * FLOW_ROW_HEIGHT + FLOW_ROW_HEIGHT / 2;
              return (
                <div
                  key={`row-${row.key}`}
                  className="absolute flex items-center gap-2"
                  style={{ left: 8, top: y - 22, width: FLOW_GUTTER - 28 }}
                >
                  {row.kind === "asset" ? (
                    <KindBadge kind={row.assetKind as AssetKind} />
                  ) : (
                    <span className="bg-muted text-muted-foreground flex size-7 shrink-0 items-center justify-center rounded-md">
                      {row.kind === "repo" ? (
                        <HistoryIcon className="size-4" />
                      ) : (
                        <GitBranch className="size-4" />
                      )}
                    </span>
                  )}
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium">
                      {row.kind === "asset"
                        ? row.label
                        : row.kind === "repo"
                          ? t("agent-sync.history.flowRepoRow")
                          : t("agent-sync.history.flowOtherRow")}
                    </p>
                    <p className="text-muted-foreground text-[10px]">{row.nodes.length}</p>
                  </div>
                </div>
              );
            })}

            {layout.rows.flatMap((row) =>
              row.nodes.map((node) => {
                const parsed = node.parsed;
                return (
                  <button
                    key={`card-${node.commit.hash}`}
                    type="button"
                    onClick={() =>
                      setSelected((previous) =>
                        previous === node.commit.hash ? null : node.commit.hash
                      )
                    }
                    className={cn(
                      "bg-background border-border shadow-soft hover:border-primary/50 focus-visible:ring-primary absolute -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-md border text-left transition-colors focus-visible:ring-2 focus-visible:outline-none",
                      selected === node.commit.hash && "border-primary ring-primary ring-2"
                    )}
                    style={{
                      left: node.x,
                      top: node.y,
                      width: FLOW_CARD_WIDTH,
                      height: FLOW_CARD_HEIGHT,
                    }}
                    title={`${node.commit.shortHash} ${node.commit.subject}`}
                  >
                    <span
                      className="absolute inset-y-0 left-0 w-1"
                      style={{ backgroundColor: node.color }}
                    />
                    <span className="block px-2.5 py-1">
                      <span className="flex items-center justify-between gap-1">
                        <span className="text-muted-foreground text-[10px]">
                          {t(ACTION_KEYS[parsed.type])}
                        </span>
                        <span className="text-muted-foreground text-[9px]">
                          {relativeTime(
                            node.commit.timestamp,
                            language,
                            t("agent-sync.history.justNow")
                          )}
                        </span>
                      </span>
                      <span className="block truncate font-mono text-[11px] font-medium">
                        {flowCardText(node)}
                      </span>
                      <span className="text-muted-foreground block truncate text-[9px]">
                        {node.branchLabel}
                      </span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </section>

      {selectedNode !== null && <CommitDetail commit={selectedNode.commit} language={language} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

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

function CommitDetail({ commit, language }: { commit: GraphCommit; language: string }) {
  const { t } = useAppTranslation();
  const parsed = parseCommitSubject(commit.subject);
  const description = parsedDescription(parsed);

  return (
    <section className="border-border bg-muted/30 rounded-md border px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground text-[11px] font-semibold tracking-wide uppercase">
          {t("agent-sync.history.selectedTitle")}
        </span>
        <span className="font-mono">{commit.shortHash}</span>
        <span className="min-w-0 flex-1 truncate">{commit.subject}</span>
        <span className="text-muted-foreground">
          {relativeTime(commit.timestamp, language, t("agent-sync.history.justNow"))}
        </span>
      </div>
      <div className="text-muted-foreground mt-1 flex flex-wrap gap-x-4 gap-y-1">
        <span>
          {t("agent-sync.history.parsed")}: {t(description.key, description.values)}
        </span>
        <span>
          {t("agent-sync.history.author")}: {commit.author}
        </span>
        <span>
          {t("agent-sync.history.time")}: {formatTime(commit.timestamp, language)}
        </span>
        <span>
          {t("agent-sync.history.parents")}: {commit.parents.length}
        </span>
        <span>
          {commit.refs.length > 0 ? commit.refs.join(", ") : t("agent-sync.history.noRefs")}
        </span>
      </div>
      <div className="text-muted-foreground mt-1 font-mono text-[10px] break-all">
        {commit.hash}
      </div>
    </section>
  );
}

function BranchMap({ commits, language }: { commits: GraphCommit[]; language: string }) {
  const { t } = useAppTranslation();
  const layout = useMemo(() => buildMap(commits), [commits]);
  const [selected, setSelected] = useState<string | null>(null);
  const selectedNode = selected === null ? null : (layout.nodeByHash.get(selected) ?? null);

  return (
    <div className="space-y-2">
      <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
        <span>{t("agent-sync.history.branches", { count: layout.stats.branches })}</span>
        <span>{t("agent-sync.history.tags", { count: layout.stats.tags })}</span>
        <span>{t("agent-sync.history.merges", { count: layout.stats.merges })}</span>
        <span>{t("agent-sync.history.forks", { count: layout.stats.forks })}</span>
        <span className="w-full sm:w-auto sm:flex-1">{t("agent-sync.history.mapHint")}</span>
      </div>

      <section className="bg-card shadow-soft rounded-lg border p-2">
        <div className="overflow-x-auto">
          <div className="relative" style={{ width: layout.width, height: layout.height }}>
            <svg
              width={layout.width}
              height={layout.height}
              className="absolute inset-0"
              aria-hidden
            >
              {layout.lines.map((line, index) => (
                <line
                  key={`guide-${line.key}`}
                  x1={MAP_GUTTER - 12}
                  x2={layout.width - MAP_RIGHT + 12}
                  y1={MAP_TOP + index * MAP_LANE_HEIGHT}
                  y2={MAP_TOP + index * MAP_LANE_HEIGHT}
                  stroke="var(--border)"
                  strokeWidth={1}
                  strokeDasharray="4 6"
                  opacity={0.6}
                />
              ))}

              {layout.lines.map((line) => {
                const points = line.commits
                  .map((hash) => layout.nodeByHash.get(hash))
                  .filter((node): node is MapNode => node !== undefined)
                  .sort((left, right) => left.x - right.x);
                if (points.length < 2) return null;
                const path = points
                  .map((node, index) => `${index === 0 ? "M" : "L"} ${node.x} ${node.y}`)
                  .join(" ");
                return (
                  <g key={line.key}>
                    <path
                      d={path}
                      fill="none"
                      stroke={line.color}
                      strokeWidth={11}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      opacity={0.14}
                    />
                    <path
                      d={path}
                      fill="none"
                      stroke={line.color}
                      strokeWidth={2.5}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeDasharray={line.kind === "remote" ? "5 5" : undefined}
                      opacity={0.9}
                    />
                  </g>
                );
              })}

              {layout.edges.map((edge) => {
                const from = layout.nodeByHash.get(edge.from);
                const to = layout.nodeByHash.get(edge.to);
                if (!from || !to) return null;
                const middle = (from.x + to.x) / 2;
                const path = `M ${from.x} ${from.y} C ${middle} ${from.y}, ${middle} ${to.y}, ${to.x} ${to.y}`;
                return (
                  <path
                    key={`${edge.from}-${edge.to}`}
                    d={path}
                    fill="none"
                    stroke={edge.color}
                    strokeWidth={2}
                    strokeDasharray={edge.kind === "merge" ? "4 4" : undefined}
                    opacity={0.6}
                  />
                );
              })}
            </svg>

            {layout.lines.map((line, index) => (
              <div
                key={`label-${line.key}`}
                className="absolute flex items-center gap-2"
                style={{
                  left: 8,
                  top: MAP_TOP + index * MAP_LANE_HEIGHT - 12,
                  width: MAP_GUTTER - 28,
                }}
              >
                <span
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: line.color }}
                />
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium">{line.label}</p>
                  <p className="text-muted-foreground text-[10px]">
                    {t(LINE_KIND_KEYS[line.kind])} · {line.commits.length}
                  </p>
                </div>
              </div>
            ))}

            {layout.nodes.map((node) => (
              <button
                key={`node-${node.commit.hash}`}
                type="button"
                onClick={() =>
                  setSelected((previous) =>
                    previous === node.commit.hash ? null : node.commit.hash
                  )
                }
                className={cn(
                  "focus-visible:ring-primary absolute -translate-x-1/2 -translate-y-1/2 rounded-full transition-transform hover:scale-125 focus-visible:ring-2 focus-visible:outline-none",
                  selected === node.commit.hash &&
                    "ring-primary ring-offset-background ring-2 ring-offset-2"
                )}
                style={{ left: node.x, top: node.y, width: 16, height: 16 }}
                aria-label={`${node.commit.shortHash} ${node.commit.subject}`}
                title={`${node.commit.shortHash} ${node.commit.subject}`}
              >
                <span
                  className="block size-full rounded-full"
                  style={{
                    backgroundColor: node.isMerge ? "var(--background)" : node.color,
                    border: `2px solid ${node.color}`,
                    boxShadow: node.isFork ? `0 0 0 4px ${node.color}33` : undefined,
                  }}
                />
              </button>
            ))}

            {layout.nodes.flatMap((node) =>
              node.refs.map((ref, index) => (
                <span
                  key={`${node.commit.hash}-${ref.kind}-${ref.name}`}
                  className={cn(
                    "absolute -translate-x-1/2 -translate-y-full rounded-full border px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap",
                    ref.kind === "tag"
                      ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400"
                      : ref.kind === "remote"
                        ? "border-border bg-muted/60 text-muted-foreground"
                        : "border-primary/40 bg-primary/10 text-foreground"
                  )}
                  style={{ left: node.x, top: node.y - 12 - index * 19 }}
                >
                  {ref.kind === "tag" ? `◆ ${ref.name}` : ref.name}
                </span>
              ))
            )}
          </div>
        </div>
      </section>

      {selectedNode !== null && <CommitDetail commit={selectedNode.commit} language={language} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The tab
// ---------------------------------------------------------------------------

type HistoryView = "flow" | "map" | "graph";

export function HistoryTab() {
  const { t, language } = useAppTranslation();
  const { status, setTab } = useAgentSyncPage();

  const initialized = status.data?.repo.initialized ?? false;
  const repoPath = status.data?.repo.path ?? "";
  const head = status.data?.repo.head ?? "";

  const [view, setView] = useState<HistoryView>("flow");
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

  const graphLayout = useMemo(() => buildGraphLayout(commits ?? []), [commits]);
  const graphWidth = GRAPH_PADDING * 2 + graphLayout.laneCount * LANE_WIDTH;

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
          {commits !== null && commits.length > 0 && view === "graph" && (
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
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <div className="border-border inline-flex rounded-md border p-0.5">
            <Button
              variant={view === "flow" ? "secondary" : "ghost"}
              size="sm"
              onClick={() => setView("flow")}
            >
              {t("agent-sync.history.viewFlow")}
            </Button>
            <Button
              variant={view === "map" ? "secondary" : "ghost"}
              size="sm"
              onClick={() => setView("map")}
            >
              {t("agent-sync.history.viewMap")}
            </Button>
            <Button
              variant={view === "graph" ? "secondary" : "ghost"}
              size="sm"
              onClick={() => setView("graph")}
            >
              {t("agent-sync.history.viewGraph")}
            </Button>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={refresh}
            disabled={loading || status.loading}
          >
            <RefreshCw className={loading || status.loading ? "animate-spin" : undefined} />
            {loading ? t("agent-sync.loading") : t("agent-sync.refresh")}
          </Button>
        </div>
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

      {initialized &&
        error === null &&
        commits !== null &&
        commits.length > 0 &&
        view === "flow" && <AssetFlow commits={commits} language={language} />}

      {initialized &&
        error === null &&
        commits !== null &&
        commits.length > 0 &&
        view === "map" && <BranchMap commits={commits} language={language} />}

      {initialized &&
        error === null &&
        commits !== null &&
        commits.length > 0 &&
        view === "graph" && (
          <section className="bg-card shadow-soft rounded-lg border p-2">
            {commits.length === 1 && (
              <p className="text-muted-foreground px-2 py-1 text-xs">
                {t("agent-sync.history.singleCommit")}
              </p>
            )}
            <ol className="m-0 list-none p-0">
              {graphLayout.rows.map((row) => {
                const parsed = parseCommitSubject(row.commit.subject);
                return (
                  <li
                    key={row.commit.hash}
                    className="hover:bg-accent/30 border-border/60 flex items-stretch gap-2 rounded-md border-b pr-2 last:border-b-0"
                  >
                    <GraphCell row={row} width={graphWidth} />
                    <div className="min-w-0 flex-1 py-1.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        {row.commit.refs.map((ref) => {
                          const parsedRef = parseRef(ref);
                          return (
                            <ToneBadge key={ref} tone={parsedRef.tone} className="font-mono">
                              {parsedRef.label}
                            </ToneBadge>
                          );
                        })}
                        <span className="text-muted-foreground font-mono text-xs">
                          {row.commit.shortHash}
                        </span>
                        <span className="text-muted-foreground text-[10px]">
                          {t(ACTION_KEYS[parsed.type])}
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
                );
              })}
            </ol>
          </section>
        )}
    </div>
  );
}
