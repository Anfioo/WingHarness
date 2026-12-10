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

/** The asset version a commit records, when its subject carries one. */
function commitVersion(parsed: ParsedCommit): string | null {
  switch (parsed.type) {
    case "publish":
      return parsed.version;
    case "metaBump":
      return parsed.to;
    case "metaBase":
      return parsed.version;
    case "fork":
    case "merge":
      return parsed.version;
    default:
      return null;
  }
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
      const siblings = byAsset.get(assetKey(parsed.kind, parsed.id)) ?? [];
      const publishes = siblings.filter(
        (candidate) =>
          candidate.parsed.type === "publish" && candidate.parsed.version === parsed.version
      );
      const sourceLineage = aliases.get(parsed.source);
      const scoped =
        sourceLineage === undefined
          ? []
          : publishes.filter((candidate) => lineageOfHash(candidate.commit.hash) === sourceLineage);
      let target: CommitNode | undefined =
        closestOlder(scoped, node) ??
        scoped[0] ??
        publishes.find(
          (candidate) => lineageOfHash(candidate.commit.hash) !== lineageOfHash(node.commit.hash)
        ) ??
        publishes[0];

      // A fork copies the asset's *current version*, which a metadata-only
      // commit can advance after the last publish — a supported-agents edit
      // bumps the patch version without producing a publish commit. When no
      // release carries the fork's version, land the wire on the newest commit
      // of that asset in the source history that predates the fork.
      if (target === undefined) {
        const candidates = siblings.filter((candidate) => {
          if (candidate.commit.hash === node.commit.hash) return false;
          if (candidate.index <= node.index) return false;
          const lineage = lineageOfHash(candidate.commit.hash);
          if (lineage === lineageOfHash(node.commit.hash)) return false;
          if (sourceLineage !== undefined && lineage !== sourceLineage) return false;
          return true;
        });
        const exact = candidates.filter(
          (candidate) => commitVersion(candidate.parsed) === parsed.version
        );
        target =
          closestOlder(exact, node) ?? closestOlder(candidates, node) ?? exact[0] ?? candidates[0];
      }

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
// The board: one column per history, one card per asset path
// ---------------------------------------------------------------------------

/**
 * A commit as a link in a path's chain. The chain uses the store's own
 * vocabulary: a metadata bump, a supported-agents edit, a publish, a fork or a
 * merge, and a plain commit for anything else.
 */
export type ChainEvent = "meta" | "agents" | "publish" | "fork" | "merge" | "commit";

export type ChainNode = {
  node: CommitNode;
  event: ChainEvent;
  /** The asset path the node belongs to (`skill/foo`), or "" for a plain commit. */
  path: string;
  /** A fork or merge's source branch, as written in the subject. */
  source: string | null;
  /** A fork or merge whose source commit is not in the loaded log. */
  warn: boolean;
};

export type PathCard = {
  /** `skill/foo`, or "" for commits that speak about no asset. */
  key: string;
  kind: AssetKind | null;
  id: string | null;
  /** Oldest first, so the chain reads the way it grew. */
  nodes: ChainNode[];
};

export type BranchColumn = {
  lineage: Lineage;
  /** The history's colour, as a CSS colour. */
  color: string;
  /** The history's origin: its initialization commit, else its oldest commit. */
  root: CommitNode;
  /** How many filtered commits the column holds. */
  commits: number;
  cards: PathCard[];
};

export type BoardWire = {
  id: string;
  /** The fork or merge commit the wire points at. */
  fork: string;
  /** The asset path the fork carries. */
  path: string;
  /** The history the fork sits in. */
  forkColumn: string;
  /** The source commit, when the log carries it. */
  source: string | null;
  /** The history the source commit sits in, when the log carries it. */
  sourceColumn: string | null;
  /** True when no source commit could be found at all. */
  warn: boolean;
  /** True when the source commit is in the log but not in the filtered view. */
  filtered: boolean;
};

export type Board = {
  columns: BranchColumn[];
  wires: BoardWire[];
  /** Every asset path on the board, sorted. */
  paths: string[];
};

/** The `kind/id` path a commit speaks about, or null. */
export function assetPathOf(parsed: ParsedCommit): string | null {
  const asset = assetOf(parsed);
  return asset === null ? null : assetKey(asset.kind, asset.id);
}

const KIND_RANK: Record<string, number> = { skill: 0, mcp: 1, agent: 2 };

function chainEventOf(parsed: ParsedCommit): ChainEvent {
  switch (parsed.type) {
    case "metaBump":
    case "metaBase":
      return "meta";
    case "metaAgents":
      return "agents";
    case "publish":
      return "publish";
    case "fork":
      return "fork";
    case "merge":
      return "merge";
    default:
      return "commit";
  }
}

/** The commit a fork or merge came from, when the log carries it. */
function sourceCommitOf(model: HistoryModel, hash: string): CommitNode | null {
  for (const relation of model.relations.get(hash) ?? []) {
    if (relation.kind !== "source") continue;
    return model.byHash.get(relation.hash) ?? null;
  }
  return null;
}

/** The history's origin: its oldest initialization commit, else its oldest commit. */
function rootOf(lineage: Lineage): CommitNode | undefined {
  for (let index = lineage.commits.length - 1; index >= 0; index -= 1) {
    const node = lineage.commits[index];
    if (node.parsed.type === "initStore" || node.parsed.type === "initProject") return node;
  }
  return lineage.commits[lineage.commits.length - 1];
}

function cardRank(card: PathCard): [number, string] {
  if (card.kind === null) return [3, ""];
  return [KIND_RANK[card.kind] ?? 3, card.id ?? ""];
}

/**
 * Turns the filtered view into the board: one column per history, one card per
 * asset path inside it, and one wire per fork or merge. The cards are the
 * chains the reference draws — oldest first, so a metadata bump sits above the
 * publish it produced — and the wires are the cross-branch edges the chains
 * cannot show on their own.
 */
export function buildBoard(view: HistoryView, model: HistoryModel): Board {
  const columns: BranchColumn[] = [];
  const wires: BoardWire[] = [];
  const paths = new Set<string>();

  for (const entry of view.lineages) {
    const lineage = entry.lineage;
    const root = rootOf(lineage);
    if (root === undefined) continue;

    const groups = new Map<string, ChainNode[]>();
    for (const node of entry.nodes) {
      if (node.commit.hash === root.commit.hash) continue;
      const path = assetPathOf(node.parsed) ?? "";
      const event = chainEventOf(node.parsed);
      const source =
        node.parsed.type === "fork" || node.parsed.type === "merge" ? node.parsed.source : null;
      const chainNode: ChainNode = {
        node,
        event,
        path,
        source,
        warn: source !== null && sourceCommitOf(model, node.commit.hash) === null,
      };
      const list = groups.get(path) ?? [];
      list.push(chainNode);
      groups.set(path, list);
    }

    const cards: PathCard[] = [];
    for (const [key, list] of groups) {
      list.sort((left, right) => right.node.index - left.node.index);
      const asset = assetOf(list[0].node.parsed);
      cards.push({
        key,
        kind: asset !== null && isAssetKind(asset.kind) ? asset.kind : null,
        id: asset?.id ?? null,
        nodes: list,
      });
      if (key !== "") paths.add(key);
    }
    cards.sort((left, right) => {
      const [leftRank, leftId] = cardRank(left);
      const [rightRank, rightId] = cardRank(right);
      if (leftRank !== rightRank) return leftRank - rightRank;
      return leftId.localeCompare(rightId);
    });

    for (const card of cards) {
      for (const chainNode of card.nodes) {
        if (chainNode.source === null) continue;
        const source = sourceCommitOf(model, chainNode.node.commit.hash);
        const sourceLineage =
          source === null ? null : (model.lineageOf.get(source.commit.hash) ?? null);
        wires.push({
          id: `${chainNode.node.commit.hash}:${card.key}`,
          fork: chainNode.node.commit.hash,
          path: card.key,
          forkColumn: lineage.key,
          source: source?.commit.hash ?? null,
          sourceColumn: sourceLineage?.key ?? null,
          warn: source === null,
          filtered: source !== null && !view.hashes.has(source.commit.hash),
        });
      }
    }

    columns.push({
      lineage,
      color: `hsl(var(--graph-${lineage.colorIndex}))`,
      root,
      commits: entry.nodes.length,
      cards,
    });
  }

  return {
    columns,
    wires,
    paths: [...paths].sort(),
  };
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
