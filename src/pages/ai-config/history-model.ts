// The History tab's model.
//
// `agent_sync_history` returns one flat `git log --all --date-order` list. That
// list mixes the main store with every project store, so this module turns it
// into something a reader can follow:
//
// - `lineages`: the disconnected histories (main plus one per project branch),
//   discovered as connected components of the parent graph;
// - `relations`: the commits that correspond to each other even though git does
//   not link them — a metadata bump to the publish it produced, a fork or merge
//   to the source branch's publish of the same version, and a project baseline
//   to the merge that set it.
//
// Nothing here touches the repository; the backend stays the only reader.

import type { AssetKind, GraphCommit } from "@/commands";

// ---------------------------------------------------------------------------
// Commit subjects
// ---------------------------------------------------------------------------

/**
 * The engine writes one of a handful of subjects:
 *
 * - `chore: initialize agent-sync store`
 * - `chore: initialize project store <id>`
 * - `meta(<kind>/<id>): v<old> -> v<new>`
 * - `meta(<kind>/<id>): supported agents: <list>`
 * - `meta(<kind>/<id>): base v<version>`
 * - `<kind>(<id>): <action> (v<version>)`
 * - `fork[<source>](<kind>/<id>): v<version>`
 * - `merge[<source>](<kind>/<id>): v<version>`
 */
export type ParsedCommit =
  | { type: "initStore" }
  | { type: "initProject"; project: string }
  | { type: "metaBump"; kind: string; id: string; from: string; to: string }
  | { type: "metaAgents"; kind: string; id: string; agents: string }
  | { type: "metaBase"; kind: string; id: string; version: string }
  | { type: "publish"; kind: string; id: string; action: string; version: string }
  | { type: "fork"; kind: string; id: string; source: string; version: string }
  | { type: "merge"; kind: string; id: string; source: string; version: string }
  | { type: "other" };

export type CommitEvent = ParsedCommit["type"];

export function parseCommitSubject(subject: string): ParsedCommit {
  if (subject === "chore: initialize agent-sync store") return { type: "initStore" };

  const initProject = subject.match(/^chore: initialize project store (.+)$/);
  if (initProject) return { type: "initProject", project: initProject[1].trim() };

  const transfer = subject.match(/^(fork|merge)\[([^\]]+)\]\(([^/)]+)\/([^)]+)\):\s*v(.+)$/);
  if (transfer) {
    const [, verb, source, kind, id, version] = transfer;
    return verb === "fork"
      ? { type: "fork", kind, id, source, version: version.trim() }
      : { type: "merge", kind, id, source, version: version.trim() };
  }

  const meta = subject.match(/^meta\(([^/)]+)\/([^)]+)\):\s*(.*)$/);
  if (meta) {
    const [, kind, id, rest] = meta;
    const bump = rest.match(/^v(\S+) -> v(\S+)$/);
    if (bump) return { type: "metaBump", kind, id, from: bump[1], to: bump[2] };
    const agents = rest.match(/^supported agents:\s*(.*)$/);
    if (agents) return { type: "metaAgents", kind, id, agents: agents[1].trim() };
    const base = rest.match(/^base v(\S+)$/);
    if (base) return { type: "metaBase", kind, id, version: base[1] };
    return { type: "other" };
  }

  const asset = subject.match(/^(skill|mcp|agent)\(([^)]+)\):\s*(.*?)\s*\(v([^)]+)\)$/);
  if (asset) {
    return {
      type: "publish",
      kind: asset[1],
      id: asset[2],
      action: asset[3].trim(),
      version: asset[4],
    };
  }

  return { type: "other" };
}

/** The asset a subject speaks about, when it speaks about one. */
export function assetOf(parsed: ParsedCommit): { kind: string; id: string } | null {
  switch (parsed.type) {
    case "metaBump":
    case "metaAgents":
    case "metaBase":
    case "publish":
    case "fork":
    case "merge":
      return { kind: parsed.kind, id: parsed.id };
    default:
      return null;
  }
}

export function isAssetKind(value: string): value is AssetKind {
  return value === "skill" || value === "mcp" || value === "agent";
}

/** A metadata-only commit: the bookkeeping half of a release. */
export function isMetadata(parsed: ParsedCommit): boolean {
  return parsed.type === "metaBump" || parsed.type === "metaAgents" || parsed.type === "metaBase";
}

// ---------------------------------------------------------------------------
// Refs
// ---------------------------------------------------------------------------

export type RefKind = "head" | "branch" | "remote" | "tag";

export type RefInfo = {
  kind: RefKind;
  name: string;
};

/** `%D` decorations: `HEAD -> main`, `tag: v1.2.3`, `origin/main`, `main`. */
export function parseDecoration(ref: string): RefInfo | null {
  // `origin/HEAD` is a symbolic alias of the remote's default branch; it adds
  // noise without naming a second line.
  if (ref === "origin/HEAD") return null;
  if (ref.startsWith("HEAD -> ")) return { kind: "head", name: ref.slice(8).trim() };
  if (ref === "HEAD") return { kind: "head", name: "HEAD" };
  if (ref.startsWith("tag: ")) return { kind: "tag", name: ref.slice(5).trim() };
  if (ref.startsWith("origin/")) return { kind: "remote", name: ref };
  return { kind: "branch", name: ref };
}

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

export type CommitNode = {
  commit: GraphCommit;
  parsed: ParsedCommit;
  /** Position in the backend's newest-first list; lower is newer. */
  index: number;
  /** Parent hashes that are inside the loaded window. */
  parents: string[];
  /** Child hashes that are inside the loaded window. */
  children: string[];
};

export type Lineage = {
  /** The newest commit's hash: stable across filters and refreshes. */
  key: string;
  name: string;
  /** Index into the shared `--graph-*` palette. */
  colorIndex: number;
  isHead: boolean;
  refs: RefInfo[];
  /** Newest first. */
  commits: CommitNode[];
  tags: number;
  newest: number;
  oldest: number;
};

export type RelationKind = "publish" | "meta" | "source" | "merge";

/** One commit another commit corresponds to, without a git parent link. */
export type Relation = {
  hash: string;
  kind: RelationKind;
  version: string | null;
  source: string | null;
};

export type HistoryStats = {
  commits: number;
  lineages: number;
  assets: number;
  tags: number;
};

export type HistoryModel = {
  lineages: Lineage[];
  byHash: Map<string, CommitNode>;
  lineageOf: Map<string, Lineage>;
  relations: Map<string, Relation[]>;
  stats: HistoryStats;
};

/** The palette order: HEAD's lineage takes the blue slot, then distinct hues. */
const PALETTE = [1, 3, 2, 4, 5, 6, 0, 7, 8, 9];

function assetKey(kind: string, id: string): string {
  return `${kind}/${id}`;
}

function closestNewer(nodes: CommitNode[], pivot: CommitNode): CommitNode | null {
  let best: CommitNode | null = null;
  for (const node of nodes) {
    if (node.index >= pivot.index) continue;
    if (best === null || node.index > best.index) best = node;
  }
  return best;
}

function closestOlder(nodes: CommitNode[], pivot: CommitNode): CommitNode | null {
  let best: CommitNode | null = null;
  for (const node of nodes) {
    if (node.index <= pivot.index) continue;
    if (best === null || node.index < best.index) best = node;
  }
  return best;
}

/** Groups the flat log into connected histories and names each one. */
function buildLineages(byHash: Map<string, CommitNode>): {
  lineages: Lineage[];
  lineageOf: Map<string, Lineage>;
} {
  const assigned = new Set<string>();
  const components: CommitNode[][] = [];

  for (const start of byHash.values()) {
    if (assigned.has(start.commit.hash)) continue;
    const group: CommitNode[] = [];
    const stack = [start.commit.hash];
    assigned.add(start.commit.hash);

    while (stack.length > 0) {
      const hash = stack.pop();
      if (hash === undefined) break;
      const node = byHash.get(hash);
      if (node === undefined) continue;
      group.push(node);
      for (const next of [...node.parents, ...node.children]) {
        if (assigned.has(next)) continue;
        assigned.add(next);
        stack.push(next);
      }
    }

    group.sort((left, right) => left.index - right.index);
    components.push(group);
  }

  const lineages = components.map((group) => describeLineage(group));

  // HEAD's history reads first, then the most recently active project.
  lineages.sort((left, right) => {
    if (left.isHead !== right.isHead) return left.isHead ? -1 : 1;
    return right.newest - left.newest;
  });
  lineages.forEach((lineage, index) => {
    lineage.colorIndex = PALETTE[index % PALETTE.length];
  });

  const lineageOf = new Map<string, Lineage>();
  for (const lineage of lineages) {
    for (const node of lineage.commits) lineageOf.set(node.commit.hash, lineage);
  }

  return { lineages, lineageOf };
}

function describeLineage(group: CommitNode[]): Lineage {
  const refs: RefInfo[] = [];
  const seen = new Set<string>();
  let headName: string | null = null;
  let projectName: string | null = null;

  for (const node of group) {
    for (const raw of node.commit.refs) {
      const info = parseDecoration(raw);
      if (info === null) continue;
      if (info.kind === "head" && headName === null) headName = info.name;
      const key = `${info.kind}:${info.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push(info);
    }
    if (projectName === null && node.parsed.type === "initProject") {
      projectName = node.parsed.project;
    }
  }

  // HEAD first, then local branches, tags and remotes.
  const rank: Record<RefKind, number> = { head: 0, branch: 1, tag: 2, remote: 3 };
  refs.sort((left, right) => rank[left.kind] - rank[right.kind]);

  // The chapter takes the branch that owns it: HEAD's branch, else the first
  // local branch, else the project it initialized, else its tip hash.
  const localBranch = refs.find((ref) => ref.kind === "branch")?.name ?? null;
  const tip = group[0];
  const name = headName ?? localBranch ?? projectName ?? tip?.commit.shortHash ?? "";

  const tags = refs.filter((ref) => ref.kind === "tag").length;

  return {
    key: tip?.commit.hash ?? name,
    name,
    colorIndex: 0,
    isHead: headName !== null,
    refs,
    commits: group,
    tags,
    newest: tip?.commit.timestamp ?? 0,
    oldest: group[group.length - 1]?.commit.timestamp ?? 0,
  };
}

/** Links commits that correspond across the subjects, not across parent edges. */
function buildRelations(
  byHash: Map<string, CommitNode>,
  lineageOf: Map<string, Lineage>,
  lineages: Lineage[]
): Map<string, Relation[]> {
  const relations = new Map<string, Relation[]>();
  const seen = new Set<string>();

  const link = (from: CommitNode, to: CommitNode, relation: Relation) => {
    if (from.commit.hash === to.commit.hash) return;
    const key = `${from.commit.hash}|${to.commit.hash}|${relation.kind}`;
    if (seen.has(key)) return;
    seen.add(key);
    const list = relations.get(from.commit.hash) ?? [];
    list.push(relation);
    relations.set(from.commit.hash, list);
  };

  const byAsset = new Map<string, CommitNode[]>();
  for (const node of byHash.values()) {
    const asset = assetOf(node.parsed);
    if (asset === null) continue;
    const key = assetKey(asset.kind, asset.id);
    const list = byAsset.get(key) ?? [];
    list.push(node);
    byAsset.set(key, list);
  }

  const aliases = new Map<string, Lineage>();
  for (const lineage of lineages) {
    aliases.set(lineage.name, lineage);
    for (const ref of lineage.refs) {
      aliases.set(ref.name, lineage);
      if (ref.kind === "remote" && ref.name.startsWith("origin/")) {
        aliases.set(ref.name.slice("origin/".length), lineage);
      }
    }
  }

  const lineageOfHash = (hash: string): Lineage | undefined => lineageOf.get(hash);

  for (const node of byHash.values()) {
    const parsed = node.parsed;

    if (parsed.type === "metaBump") {
      const publishes = (byAsset.get(assetKey(parsed.kind, parsed.id)) ?? []).filter(
        (candidate) => candidate.parsed.type === "publish" && candidate.parsed.version === parsed.to
      );
      const target =
        publishes.find((candidate) => candidate.parents.includes(node.commit.hash)) ??
        closestNewer(
          publishes.filter(
            (candidate) => lineageOfHash(candidate.commit.hash) === lineageOfHash(node.commit.hash)
          ),
          node
        ) ??
        closestNewer(publishes, node);
      if (target !== null && target !== undefined) {
        link(node, target, {
          hash: target.commit.hash,
          kind: "publish",
          version: parsed.to,
          source: null,
        });
      }
      continue;
    }

    if (parsed.type === "publish") {
      const metas = (byAsset.get(assetKey(parsed.kind, parsed.id)) ?? []).filter(
        (candidate) =>
          candidate.parsed.type === "metaBump" && candidate.parsed.to === parsed.version
      );
      const target =
        metas.find((candidate) => node.parents.includes(candidate.commit.hash)) ??
        closestOlder(
          metas.filter(
            (candidate) => lineageOfHash(candidate.commit.hash) === lineageOfHash(node.commit.hash)
          ),
          node
        ) ??
        closestOlder(metas, node);
      if (target !== null && target !== undefined) {
        link(node, target, {
          hash: target.commit.hash,
          kind: "meta",
          version: parsed.version,
          source: null,
        });
      }
      continue;
    }

    if (parsed.type === "metaAgents") {
      const publishes = (byAsset.get(assetKey(parsed.kind, parsed.id)) ?? []).filter(
        (candidate) =>
          candidate.parsed.type === "publish" &&
          lineageOfHash(candidate.commit.hash) === lineageOfHash(node.commit.hash)
      );
      const target = closestOlder(publishes, node);
      if (target !== null && target.parsed.type === "publish") {
        link(node, target, {
          hash: target.commit.hash,
          kind: "publish",
          version: target.parsed.version,
          source: null,
        });
      }
      continue;
    }

    if (parsed.type === "metaBase") {
      const merges = (byAsset.get(assetKey(parsed.kind, parsed.id)) ?? []).filter(
        (candidate) =>
          candidate.parsed.type === "merge" && candidate.parsed.version === parsed.version
      );
      const foreign = merges.filter(
        (candidate) => lineageOfHash(candidate.commit.hash) !== lineageOfHash(node.commit.hash)
      );
      const target =
        closestOlder(foreign, node) ?? foreign[0] ?? closestOlder(merges, node) ?? merges[0];
      if (target !== undefined) {
        link(node, target, {
          hash: target.commit.hash,
          kind: "merge",
          version: parsed.version,
          source: null,
        });
      }
      continue;
    }

    if (parsed.type === "fork" || parsed.type === "merge") {
      const publishes = (byAsset.get(assetKey(parsed.kind, parsed.id)) ?? []).filter(
        (candidate) =>
          candidate.parsed.type === "publish" && candidate.parsed.version === parsed.version
      );
      const sourceLineage = aliases.get(parsed.source);
      const scoped =
        sourceLineage === undefined
          ? []
          : publishes.filter((candidate) => lineageOfHash(candidate.commit.hash) === sourceLineage);
      const target =
        closestOlder(scoped, node) ??
        scoped[0] ??
        publishes.find(
          (candidate) => lineageOfHash(candidate.commit.hash) !== lineageOfHash(node.commit.hash)
        ) ??
        publishes[0];
      if (target !== undefined) {
        link(node, target, {
          hash: target.commit.hash,
          kind: "source",
          version: parsed.version,
          source: parsed.source,
        });
      }
    }
  }

  return relations;
}

export function buildHistory(commits: GraphCommit[]): HistoryModel {
  const byHash = new Map<string, CommitNode>();
  commits.forEach((commit, index) => {
    byHash.set(commit.hash, {
      commit,
      parsed: parseCommitSubject(commit.subject),
      index,
      parents: [],
      children: [],
    });
  });

  for (const node of byHash.values()) {
    node.parents = node.commit.parents.filter((hash) => byHash.has(hash));
    for (const parent of node.parents) {
      byHash.get(parent)?.children.push(node.commit.hash);
    }
  }

  const { lineages, lineageOf } = buildLineages(byHash);
  const relations = buildRelations(byHash, lineageOf, lineages);

  const assets = new Set<string>();
  let tags = 0;
  for (const node of byHash.values()) {
    const asset = assetOf(node.parsed);
    if (asset !== null) assets.add(assetKey(asset.kind, asset.id));
  }
  for (const lineage of lineages) tags += lineage.tags;

  return {
    lineages,
    byHash,
    lineageOf,
    relations,
    stats: {
      commits: byHash.size,
      lineages: lineages.length,
      assets: assets.size,
      tags,
    },
  };
}

// ---------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------

export type HistoryFilter = {
  query: string;
  kind: AssetKind | "all";
  /** Metadata-only commits are noise when reading releases. */
  showMeta: boolean;
};

export type FilteredLineage = {
  lineage: Lineage;
  /** Newest first, already filtered. */
  nodes: CommitNode[];
  /** Distinct assets among `nodes`. */
  assets: number;
};

export type HistoryView = {
  lineages: FilteredLineage[];
  /** Only relations whose both ends survived the filter. */
  relations: Map<string, Relation[]>;
  hashes: Set<string>;
  total: number;
  assets: number;
};

// ---------------------------------------------------------------------------
// The graph layout
// ---------------------------------------------------------------------------

/**
 * The picture is a free-floating map, not a git graph and not a row of lanes.
 * Every history keeps a colour, but the nodes are scattered over a 2D field by
 * a small deterministic force simulation:
 *
 * - every pair of nodes repels, so nothing overlaps and the field stays airy;
 * - a commit is pulled toward its parents and toward the commits it corresponds
 *   to (`relations`), so a release sits near the bump that produced it;
 * - every history pulls its own commits into a loose cluster, so the colours
 *   read as regions of the map without becoming columns.
 *
 * There is no time axis: the newest commit of a history seeds its cluster, and
 * the rest settle wherever the forces put them. The simulation is seeded, so the
 * same log always produces the same picture.
 *
 * Coordinates are pixels in the picture's own space, so the renderer only has
 * to draw and the scroll container only has to scroll.
 */
export type Cluster = {
  lineage: Lineage;
  index: number;
  color: string;
  /** The cluster's centre, for the legend and the faint region wash. */
  x: number;
  y: number;
  radius: number;
};

export type GraphNode = {
  node: CommitNode;
  cluster: Cluster;
  x: number;
  y: number;
};

/**
 * The line between two commits:
 *
 * - `branch`: a git parent edge whose two ends sit in the same history. Drawn
 *   solid in the history's colour, it is the thread that strings one branch's
 *   commits together.
 * - `merge`: a parent edge that crosses into another history, which only a
 *   merge can produce.
 * - `relation`: a semantic edge with no parent link — a metadata bump to the
 *   publish it produced, a fork or merge to the source branch's publish of the
 *   same version. Drawn dashed, it is the "this came from there" line.
 *
 * The map is not a git graph: these are curves over a scattered field, not
 * lanes and elbows.
 */
export type GraphEdgeKind = "branch" | "merge" | "relation";

export type GraphEdge = {
  id: string;
  kind: GraphEdgeKind;
  /** The semantic relation for a `relation` edge, else null. */
  relation: RelationKind | null;
  source: string;
  target: string;
  /** The bezier control points, already in picture coordinates. */
  x1: number;
  y1: number;
  cx: number;
  cy: number;
  x2: number;
  y2: number;
  /** The colour the renderer should use for this line. */
  color: string;
};

export type GraphLayout = {
  clusters: Cluster[];
  nodes: Map<string, GraphNode>;
  edges: GraphEdge[];
  /** Every visible node, in a stable order, for the renderer. */
  order: string[];
  width: number;
  height: number;
};

export const GRAPH_METRICS = {
  /** Room around the field for the cluster labels and the pill text. */
  pad: 130,
  /** Preferred distance between a node and the node it is tied to. */
  link: 150,
  /** Repulsion strength; larger spreads the map out. */
  repel: 260000,
  /** How hard a history pulls its own commits into one region. */
  cluster: 0.05,
  /** How hard a commit is pulled toward its parent and its relations. */
  linkForce: 0.05,
  iterations: 520,
  /** The seed for the deterministic jitter, so a log always lays out the same. */
  seed: 0x5eed,
} as const;

/** A small deterministic PRNG (mulberry32) so the layout is reproducible. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Point = { x: number; y: number; vx: number; vy: number; cluster: Cluster };

export function layoutGraph(view: HistoryView): GraphLayout {
  const { pad, link, repel, cluster: clusterForce, linkForce, iterations, seed } = GRAPH_METRICS;
  const rand = random(seed);

  const clusters: Cluster[] = view.lineages.map((entry, index) => ({
    lineage: entry.lineage,
    index,
    color: `hsl(var(--graph-${entry.lineage.colorIndex}))`,
    x: 0,
    y: 0,
    radius: 0,
  }));
  const clusterOf = new Map<string, Cluster>();
  view.lineages.forEach((entry, index) => {
    const cluster = clusters[index];
    for (const node of entry.nodes) clusterOf.set(node.commit.hash, cluster);
  });

  // Seed each cluster on a ring so the histories start apart, and jitter every
  // commit a little so two histories never collapse onto the same point.
  const ringRadius = Math.max(180, 90 * clusters.length);
  clusters.forEach((cluster, index) => {
    const angle = (index / Math.max(1, clusters.length)) * Math.PI * 2;
    cluster.x = Math.cos(angle) * ringRadius;
    cluster.y = Math.sin(angle) * ringRadius;
  });

  const points = new Map<string, Point>();
  for (const entry of view.lineages) {
    const cluster = clusterOf.get(entry.nodes[0]?.commit.hash ?? "");
    if (cluster === undefined) continue;
    for (const node of entry.nodes) {
      points.set(node.commit.hash, {
        x: cluster.x + (rand() - 0.5) * 220,
        y: cluster.y + (rand() - 0.5) * 220,
        vx: 0,
        vy: 0,
        cluster,
      });
    }
  }

  // Ties: the git parents plus the semantic relations, both ends visible.
  const ties: Array<{ from: string; to: string }> = [];
  const seenTie = new Set<string>();
  const addTie = (from: string, to: string) => {
    if (from === to) return;
    const key = from < to ? `${from}|${to}` : `${to}|${from}`;
    if (seenTie.has(key)) return;
    seenTie.add(key);
    ties.push({ from, to });
  };
  for (const entry of view.lineages) {
    for (const node of entry.nodes) {
      for (const parent of node.parents) {
        if (points.has(parent)) addTie(node.commit.hash, parent);
      }
    }
  }
  for (const [hash, list] of view.relations) {
    if (!points.has(hash)) continue;
    for (const relation of list) {
      if (points.has(relation.hash)) addTie(hash, relation.hash);
    }
  }

  const list = [...points.entries()];
  const cooling = 0.9;

  for (let step = 0; step < iterations; step += 1) {
    const alpha = 1 - step / iterations;

    // Pairwise repulsion.
    for (let i = 0; i < list.length; i += 1) {
      const a = list[i][1];
      for (let j = i + 1; j < list.length; j += 1) {
        const b = list[j][1];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let dist2 = dx * dx + dy * dy;
        if (dist2 < 1) {
          dx = rand() - 0.5;
          dy = rand() - 0.5;
          dist2 = dx * dx + dy * dy + 1;
        }
        const dist = Math.sqrt(dist2);
        const force = repel / dist2;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }
    }

    // Ties: spring toward the linked node, and toward the preferred distance.
    for (const tie of ties) {
      const a = points.get(tie.from);
      const b = points.get(tie.to);
      if (a === undefined || b === undefined) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const force = (dist - link) * linkForce;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      a.vx += fx;
      a.vy += fy;
      b.vx -= fx;
      b.vy -= fy;
    }

    // Each history pulls its own commits into a loose region.
    for (const point of list.map((entry) => entry[1])) {
      point.vx += (point.cluster.x - point.x) * clusterForce;
      point.vy += (point.cluster.y - point.y) * clusterForce;
    }

    // Integrate, then slowly cool.
    for (const [, point] of list) {
      point.x += point.vx * alpha * cooling;
      point.y += point.vy * alpha * cooling;
      point.vx *= 0.6;
      point.vy *= 0.6;
    }
  }

  // Normalise into a padded box and derive each cluster's region.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [, point] of list) {
    if (point.x < minX) minX = point.x;
    if (point.x > maxX) maxX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.y > maxY) maxY = point.y;
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 0;
    maxY = 0;
  }
  const shiftX = pad - minX;
  const shiftY = pad - minY;
  for (const [, point] of list) {
    point.x += shiftX;
    point.y += shiftY;
  }

  const nodes = new Map<string, GraphNode>();
  for (const [hash, point] of list) {
    const node = view.lineages
      .flatMap((entry) => entry.nodes)
      .find((candidate) => candidate.commit.hash === hash);
    if (node === undefined) continue;
    nodes.set(hash, { node, cluster: point.cluster, x: point.x, y: point.y });
  }

  for (const cluster of clusters) {
    const members = [...nodes.values()].filter((entry) => entry.cluster === cluster);
    if (members.length === 0) {
      cluster.x = pad;
      cluster.y = pad;
      continue;
    }
    cluster.x = members.reduce((sum, entry) => sum + entry.x, 0) / members.length;
    cluster.y = members.reduce((sum, entry) => sum + entry.y, 0) / members.length;
    cluster.radius =
      Math.max(...members.map((entry) => Math.hypot(entry.x - cluster.x, entry.y - cluster.y))) +
      pad * 0.6;
  }

  const width = maxX - minX + pad * 2;
  const height = maxY - minY + pad * 2;
  const order = [...nodes.keys()];
  const edges = buildEdges(view, nodes);

  return { clusters, nodes, edges, order, width, height };
}

/**
 * Turns the ties into drawable curves. A tie between two commits of the same
 * history is a branch thread; one that crosses histories is a merge; a
 * semantic relation is dashed. The control point is pushed sideways from the
 * midpoint so a line bows away from the nodes it passes between, which keeps
 * the field readable instead of drawing straight chords across it.
 */
function buildEdges(view: HistoryView, nodes: Map<string, GraphNode>): GraphEdge[] {
  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  const push = (
    from: GraphNode,
    to: GraphNode,
    kind: GraphEdgeKind,
    relation: RelationKind | null,
    color: string
  ) => {
    const id = `${kind}:${from.node.commit.hash}>${to.node.commit.hash}:${relation ?? ""}`;
    if (seen.has(id)) return;
    seen.add(id);
    const { x: x1, y: y1 } = from;
    const { x: x2, y: y2 } = to;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.hypot(dx, dy) || 1;
    // Bow perpendicular to the line; the longer the line, the deeper the bow.
    const bow = Math.min(48, length * 0.16) * (kind === "relation" ? 1.4 : 1);
    const side = from.node.commit.hash < to.node.commit.hash ? 1 : -1;
    const cx = (x1 + x2) / 2 + (-dy / length) * bow * side;
    const cy = (y1 + y2) / 2 + (dx / length) * bow * side;
    edges.push({
      id,
      kind,
      relation,
      source: from.node.commit.hash,
      target: to.node.commit.hash,
      x1,
      y1,
      cx,
      cy,
      x2,
      y2,
      color,
    });
  };

  for (const entry of view.lineages) {
    for (const node of entry.nodes) {
      const child = nodes.get(node.commit.hash);
      if (child === undefined) continue;
      for (const parentHash of node.parents) {
        const parent = nodes.get(parentHash);
        if (parent === undefined) continue;
        const same = parent.cluster === child.cluster;
        push(
          parent,
          child,
          same ? "branch" : "merge",
          null,
          same ? parent.cluster.color : `hsl(var(--graph-${parent.cluster.lineage.colorIndex}))`
        );
      }
    }
  }

  for (const [hash, list] of view.relations) {
    const from = nodes.get(hash);
    if (from === undefined) continue;
    for (const relation of list) {
      const to = nodes.get(relation.hash);
      if (to === undefined) continue;
      push(from, to, "relation", relation.kind, from.cluster.color);
    }
  }

  return edges;
}

export function filterHistory(model: HistoryModel, filter: HistoryFilter): HistoryView {
  const query = filter.query.trim().toLowerCase();

  const matches = (node: CommitNode): boolean => {
    const asset = assetOf(node.parsed);
    if (filter.kind !== "all" && (asset === null || asset.kind !== filter.kind)) return false;
    if (!filter.showMeta && isMetadata(node.parsed)) return false;
    if (query === "") return true;
    const haystack = [
      node.commit.subject,
      node.commit.shortHash,
      node.commit.hash,
      node.commit.author,
      node.commit.refs.join(" "),
      asset?.id ?? "",
      asset?.kind ?? "",
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  };

  const hashes = new Set<string>();
  const assets = new Set<string>();
  const lineages: FilteredLineage[] = [];

  for (const lineage of model.lineages) {
    const nodes = lineage.commits.filter(matches);
    if (nodes.length === 0) continue;
    const lineageAssets = new Set<string>();
    for (const node of nodes) {
      const asset = assetOf(node.parsed);
      if (asset === null) continue;
      const key = assetKey(asset.kind, asset.id);
      lineageAssets.add(key);
      assets.add(key);
    }
    for (const node of nodes) hashes.add(node.commit.hash);
    lineages.push({ lineage, nodes, assets: lineageAssets.size });
  }

  const relations = new Map<string, Relation[]>();
  for (const [hash, list] of model.relations) {
    if (!hashes.has(hash)) continue;
    const visible = list.filter((relation) => hashes.has(relation.hash));
    if (visible.length > 0) relations.set(hash, visible);
  }

  return { lineages, relations, hashes, total: hashes.size, assets: assets.size };
}
