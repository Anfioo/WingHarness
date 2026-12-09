// The History tab: the store repository's commits drawn as one picture.
//
// `agent_sync_history` returns one flat `git log --all --date-order` list. This
// tab turns it into a single graph: every history the store has (the main store
// plus one per project branch) is a vertical lane, every commit is a node on its
// lane, rows are ordered by commit time so the lanes interleave, and the git
// edges connect a commit to its parents — a straight segment inside a lane, a
// curve where a merge crosses into another one. Commits that correspond without
// a parent link (a metadata bump and the publish it produced, a fork and the
// source version it came from) are drawn as dashed curves, so the picture shows
// both the real history and the meaning the subjects carry.
//
// Read-only by design: nothing here checks out, reverts or cherry-picks.

import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Bot,
  Check,
  Copy,
  CornerUpLeft,
  GitBranch,
  GitMerge,
  History as HistoryIcon,
  Link2,
  Plug,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  agentSyncErrorKey,
  agentSyncHistory,
  isAgentSyncError,
  type AgentSyncActionError,
  type AssetKind,
  type GraphCommit,
} from "@/commands";
import {
  FilterChip,
  KIND_KEYS,
  ToneBadge,
  formatTime,
  type Tone,
} from "@/components/agent-sync/display";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { useAgentSyncPage } from "./context";
import {
  assetOf,
  buildHistory,
  filterHistory,
  isAssetKind,
  isMetadata,
  layoutGraph,
  parseDecoration,
  type Cluster,
  type CommitEvent,
  type CommitNode,
  type GraphLayout,
  type GraphNode,
  type HistoryModel,
  type HistoryView,
  type Lineage,
  type ParsedCommit,
  type RefInfo,
  type Relation,
} from "./history-model";

type Translator = ReturnType<typeof useAppTranslation>["t"];

const KIND_ICONS: Record<AssetKind, LucideIcon> = {
  skill: Sparkles,
  mcp: Plug,
  agent: Bot,
};

/** Kind hues, kept apart from the lineage hues so the two never read as one. */
const KIND_COLORS: Record<AssetKind, string> = {
  skill: "var(--graph-7)",
  mcp: "var(--graph-1)",
  agent: "var(--graph-2)",
};

const ACTION_KEYS: Record<CommitEvent, string> = {
  initStore: "agent-sync.history.actionInit",
  initProject: "agent-sync.history.actionInit",
  metaBump: "agent-sync.history.actionMeta",
  metaAgents: "agent-sync.history.actionMeta",
  metaBase: "agent-sync.history.actionMeta",
  publish: "agent-sync.history.actionPublish",
  fork: "agent-sync.history.actionFork",
  merge: "agent-sync.history.actionMerge",
  other: "agent-sync.history.actionCommit",
};

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const relativeFormatters = new Map<string, Intl.RelativeTimeFormat>();
const dayFormatters = new Map<string, Intl.DateTimeFormat>();

function relativeTime(seconds: number, language: string, justNow: string): string {
  if (!seconds) return "—";
  const delta = seconds - Date.now() / 1000;
  if (Math.abs(delta) < 45) return justNow;
  let formatter = relativeFormatters.get(language);
  if (formatter === undefined) {
    formatter = new Intl.RelativeTimeFormat(language, { numeric: "auto" });
    relativeFormatters.set(language, formatter);
  }
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 31_536_000],
    ["month", 2_592_000],
    ["week", 604_800],
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
  ];
  for (const [unit, size] of units) {
    if (Math.abs(delta) >= size) return formatter.format(Math.round(delta / size), unit);
  }
  return formatter.format(Math.round(delta), "second");
}

function formatDay(seconds: number, language: string): string {
  if (!seconds) return "—";
  let formatter = dayFormatters.get(language);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat(language, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
    dayFormatters.set(language, formatter);
  }
  return formatter.format(new Date(seconds * 1000));
}

function chapterRange(lineage: Lineage, language: string): string {
  const from = formatDay(lineage.oldest, language);
  const to = formatDay(lineage.newest, language);
  return from === to ? to : `${from} – ${to}`;
}

// ---------------------------------------------------------------------------
// Small atoms
// ---------------------------------------------------------------------------

function KindGlyph({ kind }: { kind: AssetKind }) {
  const Icon = KIND_ICONS[kind];
  return (
    <Icon
      aria-hidden
      className="size-3.5 shrink-0"
      style={{ color: `hsl(${KIND_COLORS[kind]})` }}
    />
  );
}

function VersionChip({ children }: { children: ReactNode }) {
  return (
    <span className="border-border/70 bg-muted/50 text-muted-foreground shrink-0 rounded border px-1.5 py-px font-mono text-[10px] whitespace-nowrap">
      {children}
    </span>
  );
}

function RefBadge({ info }: { info: RefInfo }) {
  const tone: Tone = info.kind === "tag" ? "amber" : info.kind === "remote" ? "muted" : "sky";
  return (
    <ToneBadge tone={tone} className="px-1.5 py-0 font-mono text-[10px]">
      {info.name}
    </ToneBadge>
  );
}

function RefBadges({ refs, limit = 2 }: { refs: string[]; limit?: number }) {
  const parsed = refs.map(parseDecoration).filter((info): info is RefInfo => info !== null);
  if (parsed.length === 0) return null;
  const shown = parsed.slice(0, limit);
  const rest = parsed.length - shown.length;
  return (
    <span className="flex shrink-0 flex-wrap items-center justify-end gap-1">
      {shown.map((info) => (
        <RefBadge key={`${info.kind}:${info.name}`} info={info} />
      ))}
      {rest > 0 && <span className="text-muted-foreground font-mono text-[10px]">+{rest}</span>}
    </span>
  );
}

/** The spine marker: shape encodes the event, colour encodes the history. */
function NodeMark({ event, color }: { event: CommitEvent; color: string }) {
  const halo = { boxShadow: `0 0 0 4px color-mix(in srgb, ${color} 16%, transparent)` };
  switch (event) {
    case "publish":
      return (
        <span className="block size-2.5 rounded-full" style={{ background: color, ...halo }} />
      );
    case "fork":
      return (
        <span
          className="block size-2 rotate-45 rounded-[2px]"
          style={{ background: color, ...halo }}
        />
      );
    case "merge":
      return (
        <span
          className="bg-background block size-3 rounded-full border-2"
          style={{ borderColor: color }}
        />
      );
    case "initStore":
    case "initProject":
      return (
        <span
          className="block size-2.5 rounded-[3px] border"
          style={{
            borderColor: color,
            background: `color-mix(in srgb, ${color} 28%, transparent)`,
          }}
        />
      );
    case "metaBump":
    case "metaAgents":
    case "metaBase":
      return (
        <span
          className="bg-background block size-2.5 rounded-full border-[1.5px]"
          style={{ borderColor: color }}
        />
      );
    default:
      return <span className="bg-border block size-2 rounded-full" />;
  }
}

// ---------------------------------------------------------------------------
// Event sentences
// ---------------------------------------------------------------------------

function eventSentence(parsed: ParsedCommit, t: Translator): string {
  switch (parsed.type) {
    case "initStore":
      return t("agent-sync.history.eventInitStore");
    case "initProject":
      return t("agent-sync.history.eventInitProject", { project: parsed.project });
    case "metaBump":
      return t("agent-sync.history.eventMetaBump", {
        id: parsed.id,
        from: `v${parsed.from}`,
        to: `v${parsed.to}`,
      });
    case "metaAgents":
      return t("agent-sync.history.eventMetaAgents", {
        id: parsed.id,
        agents: parsed.agents || "—",
      });
    case "metaBase":
      return t("agent-sync.history.eventMetaBase", {
        id: parsed.id,
        version: `v${parsed.version}`,
      });
    case "publish":
      return t("agent-sync.history.eventPublish", {
        id: parsed.id,
        version: `v${parsed.version}`,
      });
    case "fork":
      return t("agent-sync.history.eventFork", {
        id: parsed.id,
        source: parsed.source,
        version: `v${parsed.version}`,
      });
    case "merge":
      return t("agent-sync.history.eventMerge", {
        id: parsed.id,
        source: parsed.source,
        version: `v${parsed.version}`,
      });
    default:
      return "";
  }
}

/**
 * The two strings a node shows on the map itself, so the picture reads without
 * hovering: a short action word (`meta`, `publish`, `fork`…) and the thing it
 * touched (`skill/foo`, `v3`, `demo`). A bare dot tells the reader nothing.
 */
function nodeLabel(
  parsed: ParsedCommit,
  subject: string,
  t: Translator
): { action: string; detail: string } {
  const action = t(ACTION_KEYS[parsed.type]);
  switch (parsed.type) {
    case "initStore":
      return { action, detail: t("agent-sync.history.nodeStore") };
    case "initProject":
      return { action, detail: parsed.project };
    case "metaBump":
      return { action, detail: `${parsed.id} · v${parsed.to}` };
    case "metaAgents":
      return { action, detail: parsed.id };
    case "metaBase":
      return { action, detail: `${parsed.id} · v${parsed.version}` };
    case "publish":
      return { action, detail: `${parsed.id} · v${parsed.version}` };
    case "fork":
    case "merge":
      return { action, detail: `${parsed.id} · v${parsed.version}` };
    default:
      return { action, detail: subject };
  }
}

/**
 * The event decides the silhouette, so the shape reads as part of the picture:
 * a release is a rounded lozenge, a metadata commit a squarer one, a fork a
 * pointed banner, a merge notched at both ends, an initialization a soft square.
 */
function nodeShape(event: CommitEvent): { radius: string; clip?: string } {
  switch (event) {
    case "publish":
      return { radius: "999px" };
    case "metaBump":
    case "metaAgents":
    case "metaBase":
      return { radius: "6px" };
    case "fork":
      return {
        radius: "4px",
        clip: "polygon(0 0, calc(100% - 7px) 0, 100% 50%, calc(100% - 7px) 100%, 0 100%)",
      };
    case "merge":
      return {
        radius: "0px",
        clip: "polygon(7px 0, 100% 0, calc(100% - 7px) 100%, 0 100%)",
      };
    case "initStore":
    case "initProject":
      return { radius: "4px" };
    default:
      return { radius: "10px" };
  }
}

function relationView(
  relation: Relation,
  target: CommitNode | undefined,
  t: Translator
): { label: string; icon: LucideIcon } {
  const parsed = target?.parsed;
  switch (relation.kind) {
    case "publish":
      if (parsed?.type === "publish") {
        return {
          label: t("agent-sync.history.relatedPublish", { version: `v${parsed.version}` }),
          icon: ArrowUpRight,
        };
      }
      break;
    case "meta":
      if (parsed?.type === "metaBump") {
        return {
          label: t("agent-sync.history.relatedMeta", {
            from: `v${parsed.from}`,
            to: `v${parsed.to}`,
          }),
          icon: ArrowDownLeft,
        };
      }
      break;
    case "source":
      return {
        label: t("agent-sync.history.relatedSource", {
          source: relation.source ?? "",
          version: relation.version ? `v${relation.version}` : "",
        }),
        icon: CornerUpLeft,
      };
    case "merge":
      if (parsed?.type === "merge") {
        return {
          label: t("agent-sync.history.relatedMerge", { version: `v${parsed.version}` }),
          icon: GitMerge,
        };
      }
      break;
  }
  return {
    label: t("agent-sync.history.relatedCommit", {
      hash: target?.commit.shortHash ?? relation.hash.slice(0, 7),
    }),
    icon: ArrowUpRight,
  };
}

function RelatedChip({
  relation,
  target,
  t,
  onFocus,
}: {
  relation: Relation;
  target: CommitNode | undefined;
  t: Translator;
  onFocus: (hash: string) => void;
}) {
  const { label, icon: Icon } = relationView(relation, target, t);
  return (
    <button
      type="button"
      onClick={() => onFocus(relation.hash)}
      title={`${label} · ${target?.commit.shortHash ?? relation.hash.slice(0, 7)}`}
      className="border-border/70 bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground focus-visible:ring-ring/50 inline-flex max-w-[14rem] items-center gap-1 rounded-full border px-1.5 py-px text-[10px] transition-colors focus-visible:ring-2 focus-visible:outline-none"
    >
      <Icon aria-hidden className="size-2.5 shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Commit detail
// ---------------------------------------------------------------------------

function CommitDetail({
  node,
  relations,
  byHash,
  t,
  language,
  onFocus,
}: {
  node: CommitNode;
  relations: Relation[];
  byHash: Map<string, CommitNode>;
  t: Translator;
  language: string;
  onFocus: (hash: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const { commit } = node;
  const refs = commit.refs.map(parseDecoration).filter((info): info is RefInfo => info !== null);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(commit.hash);
      setCopied(true);
      toast.success(t("agent-sync.history.copied"));
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can be refused; the hash is still selectable.
    }
  };

  return (
    <div className="border-border/60 mt-1 border-t px-2.5 pt-2 pb-1">
      <dl className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[11px]">
        <dt className="text-muted-foreground">{t("agent-sync.history.detailHash")}</dt>
        <dd className="flex min-w-0 items-center gap-1">
          <span className="font-mono break-all">{commit.hash}</span>
          <Button
            variant="ghost"
            size="icon-xs"
            className="text-muted-foreground shrink-0"
            aria-label={t("agent-sync.history.copyHash")}
            title={t("agent-sync.history.copyHash")}
            onClick={() => void copy()}
          >
            {copied ? <Check /> : <Copy />}
          </Button>
        </dd>

        <dt className="text-muted-foreground">{t("agent-sync.history.detailSubject")}</dt>
        <dd className="font-mono break-words">{commit.subject || "—"}</dd>

        <dt className="text-muted-foreground">{t("agent-sync.history.detailAuthor")}</dt>
        <dd className="truncate">{commit.author || "—"}</dd>

        <dt className="text-muted-foreground">{t("agent-sync.history.detailTime")}</dt>
        <dd>
          {formatTime(commit.timestamp, language)} ·{" "}
          {relativeTime(commit.timestamp, language, t("agent-sync.history.justNow"))}
        </dd>

        <dt className="text-muted-foreground">{t("agent-sync.history.detailParents")}</dt>
        <dd className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {commit.parents.length === 0 && (
            <span className="text-muted-foreground">{t("agent-sync.history.detailRoot")}</span>
          )}
          {commit.parents.map((hash) => {
            const parent = byHash.get(hash);
            return parent === undefined ? (
              <span key={hash} className="text-muted-foreground font-mono">
                {hash.slice(0, 7)}
              </span>
            ) : (
              <button
                key={hash}
                type="button"
                onClick={() => onFocus(hash)}
                className="hover:text-foreground font-mono underline-offset-2 hover:underline"
              >
                {parent.commit.shortHash}
              </button>
            );
          })}
        </dd>

        <dt className="text-muted-foreground">{t("agent-sync.history.detailRefs")}</dt>
        <dd className="flex flex-wrap items-center gap-1">
          {refs.length === 0 ? (
            <span className="text-muted-foreground">{t("agent-sync.history.detailNoRefs")}</span>
          ) : (
            refs.map((info) => <RefBadge key={`${info.kind}:${info.name}`} info={info} />)
          )}
        </dd>

        {relations.length > 0 && (
          <>
            <dt className="text-muted-foreground">{t("agent-sync.history.detailRelated")}</dt>
            <dd className="flex flex-wrap items-center gap-1">
              {relations.map((relation) => (
                <RelatedChip
                  key={`${relation.hash}:${relation.kind}`}
                  relation={relation}
                  target={byHash.get(relation.hash)}
                  t={t}
                  onFocus={onFocus}
                />
              ))}
            </dd>
          </>
        )}
      </dl>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The picture
// ---------------------------------------------------------------------------

/** The floating card's size; it is anchored to its node and never scrolls apart. */
const CARD_WIDTH = 288;

/** The legend strip: one chip per history, with its colour and counts. */
function ClusterLegend({
  clusters,
  counts,
  language,
  t,
  onHover,
}: {
  clusters: Cluster[];
  counts: Map<string, { commits: number; assets: number }>;
  language: string;
  t: Translator;
  onHover: (index: number | null) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {clusters.map((cluster) => {
        const stats = counts.get(cluster.lineage.key) ?? { commits: 0, assets: 0 };
        return (
          <button
            key={cluster.lineage.key}
            type="button"
            onMouseEnter={() => onHover(cluster.index)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(cluster.index)}
            onBlur={() => onHover(null)}
            className="hover:bg-muted/60 flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] transition-colors"
          >
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full"
              style={{ background: cluster.color }}
            />
            <span className="max-w-[10rem] truncate font-medium">{cluster.lineage.name}</span>
            {cluster.lineage.isHead && (
              <span className="font-mono text-[9px] tracking-wide text-emerald-600 dark:text-emerald-400">
                HEAD
              </span>
            )}
            <span className="text-muted-foreground tabular-nums">
              {t("agent-sync.history.chapterCommits", { count: stats.commits })}
            </span>
            <span aria-hidden className="text-muted-foreground/60">
              ·
            </span>
            <span className="text-muted-foreground tabular-nums">
              {t("agent-sync.history.chapterAssets", { count: stats.assets })}
            </span>
            <span className="text-muted-foreground/60 hidden tabular-nums sm:inline">
              {chapterRange(cluster.lineage, language)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** One commit drawn as a card beside its node on the map. */
function NodeCard({
  entry,
  relations,
  byHash,
  t,
  language,
  open,
  flash,
  side,
  onToggle,
  onFocus,
}: {
  entry: GraphNode;
  relations: Map<string, Relation[]>;
  byHash: Map<string, CommitNode>;
  t: Translator;
  language: string;
  open: boolean;
  flash: boolean;
  side: 1 | -1;
  onToggle: (hash: string) => void;
  onFocus: (hash: string) => void;
}) {
  const { node, cluster } = entry;
  const { commit, parsed } = node;
  const asset = assetOf(parsed);
  const kind = asset !== null && isAssetKind(asset.kind) ? asset.kind : null;
  const sentence = eventSentence(parsed, t);
  const list = relations.get(commit.hash) ?? [];

  return (
    <div
      id={`commit-${commit.hash}`}
      className="absolute z-30"
      style={{
        left: side === 1 ? entry.x + 14 : entry.x - 14 - CARD_WIDTH,
        top: entry.y - 12,
        width: CARD_WIDTH,
      }}
    >
      <div
        className={cn(
          "bg-background/95 rounded-lg border shadow-md backdrop-blur-sm transition-colors",
          open ? "border-border" : "border-border/60",
          flash && "animate-locate"
        )}
      >
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${commit.shortHash} ${commit.subject || sentence}`}
          onClick={() => onToggle(commit.hash)}
          className="focus-visible:ring-ring/50 absolute inset-0 z-0 rounded-lg focus-visible:ring-2 focus-visible:outline-none"
        />
        <div className="pointer-events-none relative z-10 px-2.5 py-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {kind !== null ? (
              <KindGlyph kind={kind} />
            ) : parsed.type === "initProject" ? (
              <GitBranch aria-hidden className="text-muted-foreground size-3.5 shrink-0" />
            ) : (
              <HistoryIcon aria-hidden className="text-muted-foreground size-3.5 shrink-0" />
            )}

            <span className="text-muted-foreground shrink-0 text-[10px] font-semibold tracking-wider uppercase">
              {t(ACTION_KEYS[parsed.type])}
            </span>

            {asset !== null ? (
              <span className="truncate text-sm font-medium">{asset.id}</span>
            ) : parsed.type === "initProject" ? (
              <span className="truncate text-sm font-medium">{parsed.project}</span>
            ) : parsed.type === "other" ? (
              <span className="text-muted-foreground truncate text-sm">{commit.subject}</span>
            ) : null}

            {parsed.type === "publish" && <VersionChip>v{parsed.version}</VersionChip>}
            {parsed.type === "metaBump" && (
              <VersionChip>
                v{parsed.from} → v{parsed.to}
              </VersionChip>
            )}
            {parsed.type === "metaBase" && <VersionChip>v{parsed.version}</VersionChip>}
            {(parsed.type === "fork" || parsed.type === "merge") && (
              <>
                <VersionChip>v{parsed.version}</VersionChip>
                <span className="text-muted-foreground shrink-0 font-mono text-[10px]">
                  {parsed.source}
                </span>
              </>
            )}

            <span className="ml-auto pl-2">
              <RefBadges refs={commit.refs} limit={1} />
            </span>
          </div>

          {sentence !== "" && (
            <p
              className={cn(
                "mt-0.5 line-clamp-2 text-[13px]",
                isMetadata(parsed) ? "text-muted-foreground" : "text-foreground/90"
              )}
              title={sentence}
            >
              {sentence}
            </p>
          )}

          <div className="text-muted-foreground/80 mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-[10px]">
            <span
              aria-hidden
              className="size-1.5 shrink-0 rounded-full"
              style={{ background: cluster.color }}
            />
            <span className="font-mono">{commit.shortHash}</span>
            <span aria-hidden>·</span>
            <span className="max-w-[7rem] truncate">{commit.author}</span>
            <span aria-hidden>·</span>
            <span className="tabular-nums">
              {relativeTime(commit.timestamp, language, t("agent-sync.history.justNow"))}
            </span>
            {list.length > 0 && (
              <span className="pointer-events-auto ml-auto flex flex-wrap items-center justify-end gap-1">
                {list.map((relation) => (
                  <RelatedChip
                    key={`${relation.hash}:${relation.kind}`}
                    relation={relation}
                    target={byHash.get(relation.hash)}
                    t={t}
                    onFocus={onFocus}
                  />
                ))}
              </span>
            )}
          </div>
        </div>

        {open && (
          <CommitDetail
            node={node}
            relations={list}
            byHash={byHash}
            t={t}
            language={language}
            onFocus={onFocus}
          />
        )}
      </div>
    </div>
  );
}

function GraphPicture({
  model,
  layout,
  relations,
  selected,
  flash,
  hover,
  onHover,
  onToggle,
  onFocus,
  language,
  t,
}: {
  model: HistoryModel;
  layout: GraphLayout;
  relations: Map<string, Relation[]>;
  selected: string | null;
  flash: string | null;
  hover: string | null;
  onHover: (hash: string | null) => void;
  onToggle: (hash: string) => void;
  onFocus: (hash: string) => void;
  language: string;
  t: Translator;
}) {
  // The card belongs to the node under the pointer, or to the selected node
  // when nothing is hovered, so a 200-commit map never draws 200 cards at once.
  const focus = hover ?? selected;
  const focusEntry = focus !== null ? layout.nodes.get(focus) : undefined;

  return (
    <div className="relative" style={{ width: layout.width, height: layout.height }}>
      {layout.clusters.map((cluster) => (
        <span
          key={`wash-${cluster.lineage.key}`}
          aria-hidden
          className="pointer-events-none absolute rounded-full blur-2xl"
          style={{
            left: cluster.x - cluster.radius,
            top: cluster.y - cluster.radius,
            width: cluster.radius * 2,
            height: cluster.radius * 2,
            background: cluster.color,
            opacity: 0.07,
          }}
        />
      ))}

      <svg
        aria-hidden
        className="pointer-events-none absolute inset-0"
        width={layout.width}
        height={layout.height}
      >
        {layout.edges.map((edge) => {
          const linked = focus !== null && (edge.source === focus || edge.target === focus);
          const dim = focus !== null && !linked;
          const dashed = edge.kind === "relation";
          return (
            <path
              key={edge.id}
              d={`M ${edge.x1} ${edge.y1} Q ${edge.cx} ${edge.cy} ${edge.x2} ${edge.y2}`}
              fill="none"
              style={{ stroke: edge.color }}
              strokeWidth={linked ? 2.2 : dashed ? 1 : 1.4}
              strokeLinecap="round"
              strokeDasharray={dashed ? "4 4" : undefined}
              opacity={dim ? 0.08 : dashed ? (linked ? 0.95 : 0.4) : linked ? 1 : 0.55}
            />
          );
        })}
      </svg>

      {layout.order.map((hash) => {
        const entry = layout.nodes.get(hash);
        if (entry === undefined) return null;
        const { node, cluster } = entry;
        const isFocus = focus === hash;
        const isSelected = selected === hash;
        const { action, detail } = nodeLabel(node.parsed, node.commit.subject, t);
        const shape = nodeShape(node.parsed.type);
        const tint = `color-mix(in srgb, ${cluster.color} ${isFocus ? 22 : 13}%, transparent)`;
        const edge = `color-mix(in srgb, ${cluster.color} ${isFocus ? 65 : 32}%, transparent)`;
        // The shape carries the event: a rounded release, a notched merge, a
        // pointed fork, a square baseline. It is a soft tint of the history's
        // colour with no border, so it melts into the field and its lines.
        return (
          <button
            key={`node-${hash}`}
            type="button"
            aria-label={`${node.commit.shortHash} ${action} ${detail}`}
            aria-pressed={isSelected}
            title={`${node.commit.shortHash} · ${action} · ${detail}`}
            onMouseEnter={() => onHover(hash)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(hash)}
            onBlur={() => onHover(null)}
            onClick={() => onToggle(hash)}
            className="absolute flex max-w-[240px] -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 px-2.5 py-[3px] text-left whitespace-nowrap transition-all duration-200 focus-visible:outline-none"
            style={{
              left: entry.x,
              top: entry.y,
              zIndex: isFocus ? 20 : 10,
              background: tint,
              borderRadius: shape.radius,
              clipPath: shape.clip,
              boxShadow: isFocus
                ? `0 0 0 1px ${edge}, 0 6px 18px -6px ${cluster.color}`
                : isSelected
                  ? `0 0 0 1px ${edge}`
                  : undefined,
              transform: `translate(-50%, -50%) scale(${isFocus ? 1.05 : 1})`,
            }}
          >
            <span className="flex size-3 shrink-0 items-center justify-center">
              <NodeMark event={node.parsed.type} color={cluster.color} />
            </span>
            <span
              className="shrink-0 text-[10px] font-semibold tracking-wide uppercase"
              style={{ color: cluster.color }}
            >
              {action}
            </span>
            {detail !== "" && (
              <span className="text-foreground/75 truncate font-mono text-[10px]">{detail}</span>
            )}
          </button>
        );
      })}

      {focusEntry !== undefined && (
        <NodeCard
          key={`card-${focusEntry.node.commit.hash}`}
          entry={focusEntry}
          relations={relations}
          byHash={model.byHash}
          t={t}
          language={language}
          open={selected === focusEntry.node.commit.hash}
          flash={flash === focusEntry.node.commit.hash}
          side={focusEntry.x > layout.width * 0.62 ? -1 : 1}
          onToggle={onToggle}
          onFocus={onFocus}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The graph panel
// ---------------------------------------------------------------------------

type ChronicleProps = {
  model: HistoryModel;
  view: HistoryView;
  layout: GraphLayout;
  kindCounts: Record<AssetKind, number>;
  metaCount: number;
  t: Translator;
  language: string;
  query: string;
  onQueryChange: (value: string) => void;
  kind: AssetKind | "all";
  onKindChange: (value: AssetKind | "all") => void;
  showMeta: boolean;
  onShowMetaChange: (value: boolean) => void;
  selected: string | null;
  flash: string | null;
  hover: string | null;
  onHover: (hash: string | null) => void;
  onToggleCommit: (hash: string) => void;
  onFocus: (hash: string) => void;
  onClearFilters: () => void;
};

function Chronicle({
  model,
  view,
  layout,
  kindCounts,
  metaCount,
  t,
  language,
  query,
  onQueryChange,
  kind,
  onKindChange,
  showMeta,
  onShowMetaChange,
  selected,
  flash,
  hover,
  onHover,
  onToggleCommit,
  onFocus,
  onClearFilters,
}: ChronicleProps) {
  const kinds = (Object.keys(kindCounts) as AssetKind[]).filter(
    (candidate) => kindCounts[candidate] > 0
  );
  const filtering = query.trim() !== "" || kind !== "all" || !showMeta;
  const counts = useMemo(() => {
    const map = new Map<string, { commits: number; assets: number }>();
    for (const entry of view.lineages) {
      map.set(entry.lineage.key, { commits: entry.nodes.length, assets: entry.assets });
    }
    return map;
  }, [view]);

  // Hovering a legend chip lights the cluster's newest commit, which raises the
  // card that names the history.
  const onHoverCluster = (index: number | null) => {
    if (index === null) {
      onHover(null);
      return;
    }
    const cluster = layout.clusters[index];
    const first = view.lineages.find((entry) => entry.lineage.key === cluster?.lineage.key);
    onHover(first?.nodes[0]?.commit.hash ?? null);
  };

  return (
    <div className="bg-background flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border">
      <div className="flex h-12 shrink-0 items-center gap-2 overflow-x-auto border-b px-3">
        <div className="relative shrink-0">
          <Search
            aria-hidden
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
          />
          <Input
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={t("agent-sync.history.searchPlaceholder")}
            aria-label={t("agent-sync.history.searchPlaceholder")}
            className="h-8 w-60 pl-8 text-xs"
          />
          {query !== "" && (
            <button
              type="button"
              onClick={() => onQueryChange("")}
              aria-label={t("agent-sync.history.searchClear")}
              className="text-muted-foreground hover:text-foreground absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <FilterChip active={kind === "all"} onClick={() => onKindChange("all")}>
            {t("agent-sync.history.filterAll")}
          </FilterChip>
          {kinds.map((candidate) => (
            <FilterChip
              key={candidate}
              active={kind === candidate}
              count={kindCounts[candidate]}
              onClick={() => onKindChange(kind === candidate ? "all" : candidate)}
            >
              <KindGlyph kind={candidate} />
              {t(KIND_KEYS[candidate])}
            </FilterChip>
          ))}
        </div>

        <Separator orientation="vertical" className="mx-1 h-5 shrink-0" />

        <FilterChip active={showMeta} count={metaCount} onClick={() => onShowMetaChange(!showMeta)}>
          {t("agent-sync.history.metaToggle")}
        </FilterChip>

        {filtering && (
          <Button
            variant="ghost"
            size="icon-xs"
            className="text-muted-foreground shrink-0"
            aria-label={t("agent-sync.history.clearFilters")}
            title={t("agent-sync.history.clearFilters")}
            onClick={onClearFilters}
          >
            <X />
          </Button>
        )}

        <span className="text-muted-foreground ml-auto shrink-0 pl-3 text-[11px] tabular-nums">
          {t("agent-sync.history.filteredCount", {
            shown: view.total,
            total: model.stats.commits,
          })}
        </span>
      </div>

      <div className="shrink-0 border-b px-3 py-2">
        <ClusterLegend
          clusters={layout.clusters}
          counts={counts}
          language={language}
          t={t}
          onHover={onHoverCluster}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {view.total === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
            <span className="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-full">
              <Search className="size-4" />
            </span>
            <p className="text-muted-foreground text-sm">{t("agent-sync.history.noMatches")}</p>
            <Button variant="outline" size="sm" onClick={onClearFilters}>
              {t("agent-sync.history.clearFilters")}
            </Button>
          </div>
        ) : (
          <GraphPicture
            model={model}
            layout={layout}
            relations={view.relations}
            selected={selected}
            flash={flash}
            hover={hover}
            onHover={onHover}
            t={t}
            language={language}
            onToggle={onToggleCommit}
            onFocus={onFocus}
          />
        )}
      </div>
    </div>
  );
}

// Header bits
// ---------------------------------------------------------------------------

function Stat({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Icon aria-hidden className="size-3.5 opacity-70" />
      <span className="tabular-nums">{children}</span>
    </span>
  );
}

function LegendItem({ event, children }: { event: CommitEvent; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="flex size-3 items-center justify-center">
        <NodeMark event={event} color="var(--muted-foreground)" />
      </span>
      {children}
    </span>
  );
}

// ---------------------------------------------------------------------------
// The tab
// ---------------------------------------------------------------------------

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

  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<AssetKind | "all">("all");
  const [showMeta, setShowMeta] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);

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

  const model = useMemo(() => buildHistory(commits ?? []), [commits]);
  const view = useMemo(
    () => filterHistory(model, { query, kind, showMeta }),
    [model, query, kind, showMeta]
  );
  const layout = useMemo(() => layoutGraph(view), [view]);

  const kindCounts = useMemo(() => {
    const counts: Record<AssetKind, number> = { skill: 0, mcp: 0, agent: 0 };
    let metaCount = 0;
    for (const node of model.byHash.values()) {
      const asset = assetOf(node.parsed);
      if (asset !== null && isAssetKind(asset.kind)) counts[asset.kind] += 1;
      if (isMetadata(node.parsed)) metaCount += 1;
    }
    return { counts, metaCount };
  }, [model]);

  const linkCount = useMemo(() => {
    let total = 0;
    for (const list of model.relations.values()) total += list.length;
    return total;
  }, [model]);

  useEffect(() => {
    if (flash === null) return;
    const element = document.getElementById(`commit-${flash}`);
    if (element !== null) {
      element.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
    }
    const timer = window.setTimeout(() => setFlash(null), 1600);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const focusCommit = (hash: string) => {
    if (!model.byHash.has(hash)) return;
    if (!view.hashes.has(hash)) {
      setQuery("");
      setKind("all");
      setShowMeta(true);
    }
    setSelected(hash);
    setFlash(hash);
  };

  const toggleCommit = (hash: string) => {
    setSelected((previous) => (previous === hash ? null : hash));
  };

  const clearFilters = () => {
    setQuery("");
    setKind("all");
    setShowMeta(true);
  };

  const refresh = () => {
    setTicket((value) => value + 1);
    setSelected(null);
    status.refresh();
  };

  const showStatusLoading = status.loading && status.data === null;
  const showStatusError = status.error !== null && status.data === null;
  const busy = loading || status.loading;
  const hasCommits = commits !== null && commits.length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <header className="flex shrink-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <HistoryIcon aria-hidden className="size-4" />
            {t("agent-sync.history.title")}
            {commits !== null && (
              <span className="text-muted-foreground text-xs font-normal tabular-nums">
                {t("agent-sync.history.commitCount", { count: commits.length })}
              </span>
            )}
          </h2>
          <p className="text-muted-foreground max-w-3xl text-xs">
            {t("agent-sync.history.description")}
          </p>

          {hasCommits && (
            <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-[11px]">
              <Stat icon={GitBranch}>
                {t("agent-sync.history.statLineages", { count: model.stats.lineages })}
              </Stat>
              <Stat icon={Sparkles}>
                {t("agent-sync.history.statAssets", { count: model.stats.assets })}
              </Stat>
              {model.stats.tags > 0 && (
                <Stat icon={Tag}>
                  {t("agent-sync.history.statTags", { count: model.stats.tags })}
                </Stat>
              )}
              {linkCount > 0 && (
                <Stat icon={Link2}>{t("agent-sync.history.statLinks", { count: linkCount })}</Stat>
              )}
              <span className="border-border inline-flex items-center rounded-full border px-2 py-px text-[10px] font-medium tracking-wide uppercase">
                {t("agent-sync.history.readOnly")}
              </span>
            </div>
          )}

          {hasCommits && (
            <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-[11px]">
              <LegendItem event="publish">{t("agent-sync.history.legendPublish")}</LegendItem>
              <LegendItem event="metaBump">{t("agent-sync.history.legendMeta")}</LegendItem>
              <LegendItem event="fork">{t("agent-sync.history.legendFork")}</LegendItem>
              <LegendItem event="merge">{t("agent-sync.history.legendMerge")}</LegendItem>
              <LegendItem event="initStore">{t("agent-sync.history.legendInit")}</LegendItem>
            </div>
          )}
        </div>

        <Button variant="outline" size="sm" onClick={refresh} disabled={busy}>
          <RefreshCw className={busy ? "animate-spin" : undefined} />
          {loading ? t("agent-sync.loading") : t("agent-sync.refresh")}
        </Button>
      </header>

      {showStatusLoading && (
        <section className="bg-card shadow-soft space-y-3 rounded-xl border p-4">
          {[0, 1, 2, 3, 4, 5].map((row) => (
            <div key={row} className="flex items-center gap-3">
              <Skeleton className="size-2.5 rounded-full" />
              <Skeleton className="h-3 w-64" />
            </div>
          ))}
        </section>
      )}

      {showStatusError && (
        <section className="border-destructive/40 bg-destructive/5 text-destructive flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm">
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
        <section className="border-border bg-card shadow-soft flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed px-6 py-12 text-center">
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
        <div className="bg-background flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border">
          <div className="flex h-12 shrink-0 items-center gap-3 border-b px-3">
            <Skeleton className="h-7 w-56" />
            <Skeleton className="h-6 w-16" />
            <Skeleton className="h-6 w-16" />
          </div>
          <div className="space-y-3 p-4">
            <p className="text-muted-foreground text-xs">{t("agent-sync.history.loading")}</p>
            {[0, 1, 2, 3, 4, 5, 6].map((row) => (
              <div key={row} className="flex items-center gap-3">
                <Skeleton className="h-3 w-10" />
                <Skeleton className="size-2.5 rounded-full" />
                <Skeleton className="h-9 w-full max-w-xl" />
              </div>
            ))}
          </div>
        </div>
      )}

      {initialized && error !== null && !loading && (
        <section className="border-destructive/40 bg-destructive/5 text-destructive flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm">
          <AlertTriangle className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 break-words">
            {t("agent-sync.history.loadFailed")} {t(agentSyncErrorKey(error))}
          </span>
          <Button variant="outline" size="sm" onClick={refresh} disabled={busy}>
            {t("agent-sync.common.retry")}
          </Button>
        </section>
      )}

      {initialized && error === null && commits !== null && commits.length === 0 && (
        <section className="border-border bg-card shadow-soft flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed px-6 py-12 text-center">
          <span className="bg-muted text-muted-foreground flex size-11 items-center justify-center rounded-full">
            <HistoryIcon className="size-5" />
          </span>
          <p className="text-muted-foreground max-w-md text-sm">
            {t("agent-sync.history.emptyRepo")}
          </p>
        </section>
      )}

      {initialized && error === null && hasCommits && (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          {commits.length === 1 && (
            <p className="text-muted-foreground shrink-0 text-xs">
              {t("agent-sync.history.singleCommit")}
            </p>
          )}
          <Chronicle
            model={model}
            view={view}
            layout={layout}
            kindCounts={kindCounts.counts}
            metaCount={kindCounts.metaCount}
            t={t}
            language={language}
            query={query}
            onQueryChange={setQuery}
            kind={kind}
            onKindChange={setKind}
            showMeta={showMeta}
            onShowMetaChange={setShowMeta}
            selected={selected}
            flash={flash}
            hover={hover}
            onHover={setHover}
            onToggleCommit={toggleCommit}
            onFocus={focusCommit}
            onClearFilters={clearFilters}
          />
        </div>
      )}
    </div>
  );
}
