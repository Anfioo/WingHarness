// The History tab: the store repository's commits drawn as a board.
//
// `agent_sync_history` returns one flat `git log --all --date-order` list. This
// tab turns it into a board with one column per history (the main store plus one
// per project branch). Each column starts at its origin and then carries one
// card per asset path; a card is the path's chain, oldest first — metadata,
// supported agents, releases, forks and merges. A fork or merge also draws a
// dashed wire from the source branch's release to the commit that copied it, so
// the cross-branch provenance reads without opening the commits.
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
  GitFork,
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
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { useAgentSyncPage } from "./context";
import {
  assetOf,
  assetPathOf,
  buildBoard,
  buildHistory,
  filterHistory,
  isAssetKind,
  isMetadata,
  parseDecoration,
  type Board,
  type BranchColumn,
  type ChainEvent,
  type ChainNode,
  type CommitEvent,
  type CommitNode,
  type HistoryModel,
  type HistoryView,
  type Lineage,
  type ParsedCommit,
  type PathCard,
  type RefInfo,
  type Relation,
} from "./history-model";

type Translator = ReturnType<typeof useAppTranslation>["t"];

type Endpoint = "node" | "card";

/** The Select value that means "no path picked". */
const PATH_ALL = "__all__";

const KIND_ICONS: Record<AssetKind, LucideIcon> = {
  skill: Sparkles,
  mcp: Plug,
  agent: Bot,
};

/** Kind hues, kept apart from the chain hues so the two never read as one. */
const KIND_COLORS: Record<AssetKind, string> = {
  skill: "var(--graph-7)",
  mcp: "var(--graph-1)",
  agent: "var(--graph-2)",
};

/** The chain's own palette: a border, the action word and the legend mark. */
const EVENT_TONES: Record<ChainEvent, { border: string; text: string; mark: string }> = {
  meta: {
    border: "border-l-muted-foreground/50",
    text: "text-muted-foreground",
    mark: "var(--muted-foreground)",
  },
  agents: {
    border: "border-l-amber-500",
    text: "text-amber-600 dark:text-amber-400",
    mark: "hsl(var(--graph-6))",
  },
  publish: {
    border: "border-l-emerald-500",
    text: "text-emerald-600 dark:text-emerald-400",
    mark: "hsl(var(--graph-2))",
  },
  fork: {
    border: "border-l-violet-500",
    text: "text-violet-600 dark:text-violet-400",
    mark: "hsl(var(--graph-3))",
  },
  merge: {
    border: "border-l-violet-500",
    text: "text-violet-600 dark:text-violet-400",
    mark: "hsl(var(--graph-3))",
  },
  commit: {
    border: "border-l-border",
    text: "text-muted-foreground",
    mark: "var(--muted-foreground)",
  },
};

const ACTION_KEYS: Record<CommitEvent, string> = {
  initStore: "agent-sync.history.actionInit",
  initProject: "agent-sync.history.actionInit",
  metaBump: "agent-sync.history.actionMeta",
  metaAgents: "agent-sync.history.actionAgents",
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

function RefBadgeList({ refs, limit = 2 }: { refs: RefInfo[]; limit?: number }) {
  if (refs.length === 0) return null;
  const shown = refs.slice(0, limit);
  const rest = refs.length - shown.length;
  return (
    <span className="flex shrink-0 flex-wrap items-center gap-1">
      {shown.map((info) => (
        <RefBadge key={`${info.kind}:${info.name}`} info={info} />
      ))}
      {rest > 0 && <span className="text-muted-foreground font-mono text-[10px]">+{rest}</span>}
    </span>
  );
}

/** The event marker: shape encodes the event, colour encodes the history. */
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
// Event sentences and chain labels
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
 * What one chain row shows: the action word, the thing it touched (the asset
 * path is already the card header, so the row carries the version, the agents
 * or the source branch) and an optional version chip.
 */
function chainLabel(
  chain: ChainNode,
  t: Translator
): { action: string; detail: string; chip: string | null } {
  const parsed = chain.node.parsed;
  switch (parsed.type) {
    case "metaBump":
      return {
        action: t(ACTION_KEYS.metaBump),
        detail: "",
        chip: `v${parsed.from} → v${parsed.to}`,
      };
    case "metaBase":
      return { action: t(ACTION_KEYS.metaBase), detail: "", chip: `base v${parsed.version}` };
    case "metaAgents":
      return { action: t(ACTION_KEYS.metaAgents), detail: parsed.agents || "—", chip: null };
    case "publish":
      return { action: t(ACTION_KEYS.publish), detail: "", chip: `v${parsed.version}` };
    case "fork":
    case "merge":
      return {
        action: t(ACTION_KEYS[parsed.type]),
        detail: parsed.source,
        chip: `v${parsed.version}`,
      };
    default:
      return { action: t(ACTION_KEYS.other), detail: chain.node.commit.subject, chip: null };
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
      className="border-border/70 bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground focus-visible:outline-foreground inline-flex max-w-[14rem] items-center gap-1 rounded-full border px-1.5 py-px text-[10px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      <Icon aria-hidden className="size-2.5 shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// The board
// ---------------------------------------------------------------------------

function ChainNodeRow({
  chain,
  selected,
  flash,
  onSelect,
  onHover,
  t,
}: {
  chain: ChainNode;
  selected: boolean;
  flash: boolean;
  onSelect: (chain: ChainNode) => void;
  onHover: (hash: string | null) => void;
  t: Translator;
}) {
  const { action, detail, chip } = chainLabel(chain, t);
  const tone = EVENT_TONES[chain.event];
  const hash = chain.node.commit.hash;
  return (
    <button
      type="button"
      data-commit={hash}
      aria-pressed={selected}
      title={`${chain.node.commit.shortHash} · ${action}${detail !== "" ? ` · ${detail}` : ""}`}
      onClick={() => onSelect(chain)}
      onMouseEnter={() => onHover(hash)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(hash)}
      onBlur={() => onHover(null)}
      className={cn(
        "bg-background/70 hover:bg-muted/70 focus-visible:outline-foreground flex w-full items-center gap-1.5 rounded-md border-l-2 px-1.5 py-1 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2",
        tone.border,
        selected && "ring-primary/40 bg-primary/10 ring-1",
        flash && "animate-locate"
      )}
    >
      <span className="text-muted-foreground shrink-0 font-mono text-[10px]">
        {chain.node.commit.shortHash}
      </span>
      <span className={cn("shrink-0 text-[10px] font-semibold tracking-wide uppercase", tone.text)}>
        {action}
      </span>
      {chip !== null && <VersionChip>{chip}</VersionChip>}
      {detail !== "" && (
        <span className="text-muted-foreground min-w-0 flex-1 truncate font-mono text-[10px]">
          {detail}
        </span>
      )}
      {chain.warn && (
        <AlertTriangle
          aria-label={t("agent-sync.history.warnMissingSource")}
          className="ml-auto size-3 shrink-0 text-red-600 dark:text-red-400"
        />
      )}
    </button>
  );
}

function PathCardView({
  card,
  column,
  pickedPath,
  selected,
  flash,
  onSelect,
  onPickPath,
  onHover,
  t,
}: {
  card: PathCard;
  column: BranchColumn;
  pickedPath: string | null;
  selected: string | null;
  flash: string | null;
  onSelect: (chain: ChainNode) => void;
  onPickPath: (path: string) => void;
  onHover: (hash: string | null) => void;
  t: Translator;
}) {
  const pickable = card.key !== "";
  const picked = pickable && pickedPath === card.key;
  const dimmed = pickedPath !== null && card.key !== pickedPath;
  const label = pickable ? card.key : t("agent-sync.history.generalCard");
  return (
    <section
      data-card={`${column.lineage.key}|${card.key}`}
      className={cn(
        "bg-card/40 rounded-lg border transition-all",
        picked && "border-primary/50 bg-primary/5 ring-primary/20 ring-1",
        dimmed && "opacity-40"
      )}
    >
      {pickable ? (
        <button
          type="button"
          onClick={() => onPickPath(card.key)}
          aria-pressed={picked}
          title={t("agent-sync.history.pickPath", { path: card.key })}
          className="hover:bg-muted/50 flex w-full items-center gap-1.5 rounded-t-lg px-2 py-1.5 text-left transition-colors"
        >
          {card.kind !== null ? (
            <KindGlyph kind={card.kind} />
          ) : (
            <HistoryIcon className="text-muted-foreground size-3.5 shrink-0" />
          )}
          <span className="truncate font-mono text-[11px] font-medium">{label}</span>
          <span className="text-muted-foreground ml-auto shrink-0 text-[10px] tabular-nums">
            {card.nodes.length}
          </span>
        </button>
      ) : (
        <div className="text-muted-foreground flex items-center gap-1.5 px-2 py-1.5 text-[11px] font-medium">
          <HistoryIcon className="size-3.5 shrink-0" />
          <span className="truncate" title={label}>
            {label}
          </span>
          <span className="ml-auto shrink-0 text-[10px] tabular-nums">{card.nodes.length}</span>
        </div>
      )}
      <div className="flex flex-col gap-1 px-1.5 pb-1.5">
        {card.nodes.map((chain) => (
          <ChainNodeRow
            key={chain.node.commit.hash}
            chain={chain}
            selected={selected === chain.node.commit.hash}
            flash={flash === chain.node.commit.hash}
            onSelect={onSelect}
            onHover={onHover}
            t={t}
          />
        ))}
      </div>
    </section>
  );
}

function RootNode({
  column,
  selected,
  flash,
  onSelect,
  onHover,
  t,
}: {
  column: BranchColumn;
  selected: string | null;
  flash: string | null;
  onSelect: (hash: string) => void;
  onHover: (hash: string | null) => void;
  t: Translator;
}) {
  const { root } = column;
  const parsed = root.parsed;
  const action =
    parsed.type === "initStore" || parsed.type === "initProject"
      ? t("agent-sync.history.actionInit")
      : t("agent-sync.history.actionCommit");
  const sentence =
    parsed.type === "initStore"
      ? t("agent-sync.history.eventInitStore")
      : parsed.type === "initProject"
        ? t("agent-sync.history.eventInitProject", { project: parsed.project })
        : root.commit.subject;
  const isSelected = selected === root.commit.hash;
  return (
    <button
      type="button"
      data-commit={root.commit.hash}
      aria-pressed={isSelected}
      title={`${root.commit.shortHash} · ${sentence}`}
      onClick={() => onSelect(root.commit.hash)}
      onMouseEnter={() => onHover(root.commit.hash)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(root.commit.hash)}
      onBlur={() => onHover(null)}
      className={cn(
        "bg-muted/30 hover:bg-muted/50 focus-visible:outline-foreground mb-3 w-full rounded-lg border border-dashed px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2",
        isSelected && "ring-primary/40 bg-primary/10 ring-1",
        flash === root.commit.hash && "animate-locate"
      )}
    >
      <span className="flex items-center gap-1.5">
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full"
          style={{ background: column.color }}
        />
        <span className="text-muted-foreground font-mono text-[10px]">{root.commit.shortHash}</span>
        <span className="text-muted-foreground text-[10px] font-semibold tracking-wide uppercase">
          {action}
        </span>
      </span>
      <span className="mt-0.5 line-clamp-2 block text-[11px] leading-snug" title={sentence}>
        {sentence}
      </span>
    </button>
  );
}

function BranchColumnView({
  column,
  warn,
  pickedPath,
  selected,
  flash,
  onSelect,
  onSelectRoot,
  onPickPath,
  onHover,
  t,
}: {
  column: BranchColumn;
  warn: boolean;
  pickedPath: string | null;
  selected: string | null;
  flash: string | null;
  onSelect: (chain: ChainNode) => void;
  onSelectRoot: (hash: string) => void;
  onPickPath: (path: string) => void;
  onHover: (hash: string | null) => void;
  t: Translator;
}) {
  const refs = column.lineage.refs.filter((ref) => ref.kind === "tag" || ref.kind === "remote");
  return (
    <section
      data-column={column.lineage.key}
      className={cn(
        "bg-background/40 w-72 shrink-0 rounded-xl border p-3",
        warn && "border-destructive/50"
      )}
    >
      <header className="mb-2 flex min-w-0 items-center gap-1.5 border-b pb-2">
        <span
          aria-hidden
          className="size-2.5 shrink-0 rounded-full"
          style={{ background: column.color }}
        />
        <span className="min-w-0 truncate text-xs font-semibold" title={column.lineage.name}>
          {column.lineage.name}
        </span>
        {column.lineage.isHead && (
          <ToneBadge tone="emerald" className="px-1.5 py-0 text-[9px]">
            HEAD
          </ToneBadge>
        )}
        <span className="text-muted-foreground ml-auto shrink-0 text-[10px] tabular-nums">
          {t("agent-sync.history.chapterCommits", { count: column.commits })}
        </span>
      </header>
      {refs.length > 0 && (
        <div className="mb-2 flex items-center gap-1">
          <RefBadgeList refs={refs} limit={2} />
        </div>
      )}
      <RootNode
        column={column}
        selected={selected}
        flash={flash}
        onSelect={onSelectRoot}
        onHover={onHover}
        t={t}
      />
      <div className="flex flex-col gap-2">
        {column.cards.map((card) => (
          <PathCardView
            key={card.key}
            card={card}
            column={column}
            pickedPath={pickedPath}
            selected={selected}
            flash={flash}
            onSelect={onSelect}
            onPickPath={onPickPath}
            onHover={onHover}
            t={t}
          />
        ))}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// The fork wires
// ---------------------------------------------------------------------------

type MeasuredWire = {
  id: string;
  fork: string;
  source: string | null;
  path: string;
  d: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  colorFrom: string;
  colorTo: string;
  warn: boolean;
};

/**
 * The wires are measured from the rendered cards, not computed from the model:
 * a card's height depends on its chain, so the only reliable anchor is the DOM.
 * The layer sits above the columns with pointer events off, exactly like the
 * reference, and re-measures whenever the board, the hidden branches or the
 * endpoint mode changes.
 */
function WireLayer({
  board,
  hidden,
  endpoint,
  contentRef,
  pickedPath,
  hover,
}: {
  board: Board;
  hidden: Set<string>;
  endpoint: Endpoint;
  contentRef: RefObject<HTMLDivElement | null>;
  pickedPath: string | null;
  hover: string | null;
}) {
  const [wires, setWires] = useState<MeasuredWire[]>([]);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (content === null) return;
    let disposed = false;

    const measure = () => {
      if (disposed) return;
      const box = content.getBoundingClientRect();
      const colors = new Map(board.columns.map((column) => [column.lineage.key, column.color]));
      const next: MeasuredWire[] = [];

      for (const wire of board.wires) {
        if (hidden.has(wire.forkColumn)) continue;
        if (wire.filtered) continue;
        if (wire.sourceColumn !== null && hidden.has(wire.sourceColumn)) continue;

        const forkNode = content.querySelector<HTMLElement>(`[data-commit="${wire.fork}"]`);
        if (forkNode === null) continue;
        const sourceNode =
          wire.source === null
            ? null
            : content.querySelector<HTMLElement>(`[data-commit="${wire.source}"]`);
        if (!wire.warn && sourceNode === null) continue;

        const forkNodeRect = forkNode.getBoundingClientRect();
        const forkCard =
          endpoint === "card"
            ? content.querySelector<HTMLElement>(`[data-card="${wire.forkColumn}|${wire.path}"]`)
            : null;
        const forkRect = forkCard?.getBoundingClientRect() ?? forkNodeRect;
        const x2 = forkRect.left - box.left;
        const y2 = forkRect.top - box.top + forkRect.height / 2;

        let x1: number;
        let y1: number;
        if (wire.warn) {
          const column = content.querySelector<HTMLElement>(`[data-column="${wire.forkColumn}"]`);
          x1 = (column?.getBoundingClientRect().left ?? box.left) - box.left + 12;
          y1 = forkNodeRect.top - box.top + forkNodeRect.height / 2;
        } else if (sourceNode !== null) {
          const sourceCard =
            endpoint === "card" && wire.sourceColumn !== null
              ? content.querySelector<HTMLElement>(
                  `[data-card="${wire.sourceColumn}|${wire.path}"]`
                )
              : null;
          const sourceRect =
            sourceCard?.getBoundingClientRect() ?? sourceNode.getBoundingClientRect();
          x1 = sourceRect.right - box.left;
          y1 = sourceRect.top - box.top + sourceRect.height / 2;
        } else {
          continue;
        }

        const dx = Math.max(40, Math.abs(x2 - x1) * 0.5);
        const sign = x2 >= x1 ? 1 : -1;
        const d = `M ${x1} ${y1} C ${x1 + dx * sign} ${y1}, ${x2 - dx * sign} ${y2}, ${x2} ${y2}`;
        next.push({
          id: wire.id,
          fork: wire.fork,
          source: wire.source,
          path: wire.path,
          d,
          x1,
          y1,
          x2,
          y2,
          colorFrom: wire.warn
            ? "var(--destructive)"
            : (colors.get(wire.sourceColumn ?? "") ??
              colors.get(wire.forkColumn) ??
              "var(--muted-foreground)"),
          colorTo: wire.warn
            ? "var(--destructive)"
            : (colors.get(wire.forkColumn) ?? "var(--muted-foreground)"),
          warn: wire.warn,
        });
      }

      setWires(next);
      setSize({ width: content.scrollWidth, height: content.scrollHeight });
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    window.addEventListener("resize", measure);
    if (document.fonts) void document.fonts.ready.then(measure);
    return () => {
      disposed = true;
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [board, hidden, endpoint, contentRef]);

  if (wires.length === 0) return null;

  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-0 z-20 overflow-visible"
      width={size.width}
      height={size.height}
    >
      <defs>
        {wires.map((wire, index) => (
          <g key={wire.id}>
            {!wire.warn && (
              <linearGradient
                id={`history-wire-grad-${index}`}
                gradientUnits="userSpaceOnUse"
                x1={wire.x1}
                y1={wire.y1}
                x2={wire.x2}
                y2={wire.y2}
              >
                <stop offset="0%" style={{ stopColor: wire.colorFrom }} />
                <stop offset="100%" style={{ stopColor: wire.colorTo }} />
              </linearGradient>
            )}
            <marker
              id={`history-wire-arrow-${index}`}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: wire.colorTo }} />
            </marker>
          </g>
        ))}
      </defs>
      {wires.map((wire, index) => {
        const highlighted =
          hover !== null
            ? hover === wire.fork || hover === wire.source
            : pickedPath !== null && pickedPath === wire.path;
        const dimmed = (hover !== null || pickedPath !== null) && !highlighted;
        return (
          <g key={wire.id}>
            <path
              d={wire.d}
              fill="none"
              style={{
                stroke: wire.warn ? "var(--destructive)" : `url(#history-wire-grad-${index})`,
              }}
              strokeWidth={highlighted ? 2.4 : 1.6}
              strokeLinecap="round"
              strokeDasharray="5 4"
              markerEnd={`url(#history-wire-arrow-${index})`}
              opacity={dimmed ? 0.08 : highlighted ? 1 : 0.55}
            />
            {!wire.warn && (
              <circle
                cx={wire.x1}
                cy={wire.y1}
                r={2.5}
                fill={wire.colorFrom}
                opacity={dimmed ? 0.1 : 1}
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// The footer
// ---------------------------------------------------------------------------

function CommitFooter({
  node,
  relations,
  byHash,
  t,
  language,
  onFocus,
  onClose,
}: {
  node: CommitNode;
  relations: Relation[];
  byHash: Map<string, CommitNode>;
  t: Translator;
  language: string;
  onFocus: (hash: string) => void;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const { commit, parsed } = node;
  const refs = commit.refs.map(parseDecoration).filter((info): info is RefInfo => info !== null);
  const sentence = eventSentence(parsed, t);
  const footerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    footerRef.current?.scrollIntoView({ block: "nearest" });
  }, [commit.hash]);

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
    <div ref={footerRef} className="max-h-52 shrink-0 overflow-y-auto border-t px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-muted-foreground text-[10px] font-semibold tracking-wide uppercase">
          {t("agent-sync.history.detailHash")}
        </span>
        <span className="font-mono text-[11px] break-all">{commit.hash}</span>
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
        <span
          className="min-w-0 flex-[1_1_13rem] truncate text-xs font-medium"
          title={commit.subject}
        >
          {commit.subject || "—"}
        </span>
        <span className="text-muted-foreground text-[11px]">{commit.author || "—"}</span>
        <span className="text-muted-foreground text-[11px] tabular-nums">
          {formatTime(commit.timestamp, language)}
        </span>
        <span className="text-muted-foreground text-[11px] tabular-nums">
          {relativeTime(commit.timestamp, language, t("agent-sync.history.justNow"))}
        </span>
        <Button
          variant="ghost"
          size="icon-xs"
          className="text-muted-foreground ml-auto shrink-0"
          aria-label={t("agent-sync.history.closeDetail")}
          title={t("agent-sync.history.closeDetail")}
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      {sentence !== "" && <p className="text-muted-foreground mt-1 text-[11px]">{sentence}</p>}
      <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
        <span className="inline-flex flex-wrap items-center gap-1">
          <span className="text-[10px] tracking-wide uppercase">
            {t("agent-sync.history.detailParents")}
          </span>
          {commit.parents.length === 0 ? (
            <span>{t("agent-sync.history.detailRoot")}</span>
          ) : (
            commit.parents.map((hash) => {
              const parent = byHash.get(hash);
              return parent === undefined ? (
                <span key={hash} className="font-mono">
                  {hash.slice(0, 7)}
                </span>
              ) : (
                <button
                  key={hash}
                  type="button"
                  onClick={() => onFocus(hash)}
                  className="font-mono underline-offset-2 hover:underline"
                >
                  {parent.commit.shortHash}
                </button>
              );
            })
          )}
        </span>
        <span className="inline-flex flex-wrap items-center gap-1">
          <span className="text-[10px] tracking-wide uppercase">
            {t("agent-sync.history.detailRefs")}
          </span>
          {refs.length === 0 ? (
            <span>{t("agent-sync.history.detailNoRefs")}</span>
          ) : (
            <RefBadgeList refs={refs} limit={3} />
          )}
        </span>
        {relations.length > 0 && (
          <span className="inline-flex flex-wrap items-center gap-1">
            <span className="text-[10px] tracking-wide uppercase">
              {t("agent-sync.history.detailRelated")}
            </span>
            {relations.map((relation) => (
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
  );
}

function BoardSummary({
  branches,
  paths,
  links,
  warnings,
  t,
}: {
  branches: number;
  paths: number;
  links: number;
  warnings: number;
  t: Translator;
}) {
  return (
    <div className="text-muted-foreground flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t px-3 py-2 text-[11px]">
      <span>{t("agent-sync.history.summaryBranches", { count: branches })}</span>
      <span aria-hidden>·</span>
      <span>{t("agent-sync.history.summaryPaths", { count: paths })}</span>
      <span aria-hidden>·</span>
      <span>{t("agent-sync.history.summaryLinks", { count: links })}</span>
      {warnings > 0 && (
        <>
          <span aria-hidden>·</span>
          <span className="text-foreground inline-flex items-center gap-1">
            <AlertTriangle className="size-3 shrink-0 text-red-600 dark:text-red-400" />
            {t("agent-sync.history.summaryWarnings", { count: warnings })}
          </span>
        </>
      )}
      <span className="ml-auto">{t("agent-sync.history.summaryHint")}</span>
    </div>
  );
}

function BranchChip({
  column,
  hidden,
  onToggle,
  language,
  t,
}: {
  column: BranchColumn;
  hidden: boolean;
  onToggle: () => void;
  language: string;
  t: Translator;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={!hidden}
      title={t(hidden ? "agent-sync.history.showBranch" : "agent-sync.history.hideBranch", {
        name: column.lineage.name,
      })}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] transition-colors",
        hidden ? "text-muted-foreground border-dashed opacity-60" : "hover:bg-muted/60"
      )}
    >
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-full"
        style={{ background: hidden ? "var(--muted-foreground)" : column.color }}
      />
      <span className="max-w-[10rem] truncate font-medium">{column.lineage.name}</span>
      {column.lineage.isHead && (
        <span className="font-mono text-[9px] tracking-wide text-emerald-600 dark:text-emerald-400">
          HEAD
        </span>
      )}
      <span className="text-muted-foreground tabular-nums">
        {t("agent-sync.history.chapterCommits", { count: column.commits })}
      </span>
      <span className="text-muted-foreground hidden tabular-nums sm:inline">
        {chapterRange(column.lineage, language)}
      </span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// The board panel
// ---------------------------------------------------------------------------

type BoardPanelProps = {
  model: HistoryModel;
  view: HistoryView;
  board: Board;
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
  onClearFilters: () => void;
};

/** Smooth scrolling unless the user asked for less motion. */
function historyScrollBehavior(): ScrollBehavior {
  if (typeof window === "undefined") return "auto";
  const reduced =
    document.documentElement.classList.contains("reduce-motion") ||
    (typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  return reduced ? "auto" : "smooth";
}

function BoardPanel({
  model,
  view,
  board,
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
  onClearFilters,
}: BoardPanelProps) {
  const [hiddenBranches, setHiddenBranches] = useState<Set<string>>(() => new Set());
  const [showWires, setShowWires] = useState(true);
  const [endpoint, setEndpoint] = useState<Endpoint>("node");
  const [pickedPath, setPickedPath] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);

  const columns = useMemo(
    () => board.columns.filter((column) => !hiddenBranches.has(column.lineage.key)),
    [board, hiddenBranches]
  );

  const paths = useMemo(() => {
    const set = new Set<string>();
    for (const column of columns) {
      for (const card of column.cards) {
        if (card.key !== "") set.add(card.key);
      }
    }
    return [...set].sort();
  }, [columns]);

  const warnColumns = useMemo(() => {
    const set = new Set<string>();
    for (const wire of board.wires) {
      if (wire.warn) set.add(wire.forkColumn);
    }
    return set;
  }, [board]);

  const drawnWires = useMemo(() => {
    if (!showWires) return 0;
    let count = 0;
    for (const wire of board.wires) {
      if (hiddenBranches.has(wire.forkColumn)) continue;
      if (wire.warn) {
        count += 1;
        continue;
      }
      if (wire.source === null || wire.sourceColumn === null) continue;
      if (hiddenBranches.has(wire.sourceColumn)) continue;
      if (wire.filtered) continue;
      count += 1;
    }
    return count;
  }, [board, hiddenBranches, showWires]);

  const warnings = useMemo(
    () => board.wires.filter((wire) => wire.warn && !hiddenBranches.has(wire.forkColumn)).length,
    [board, hiddenBranches]
  );

  useEffect(() => {
    if (selected !== null && !view.hashes.has(selected)) setSelected(null);
  }, [selected, view]);

  useEffect(() => {
    if (pickedPath !== null && !paths.includes(pickedPath)) setPickedPath(null);
  }, [pickedPath, paths]);

  useEffect(() => {
    if (flash === null) return;
    const element = document.querySelector<HTMLElement>(`[data-commit="${flash}"]`);
    if (element) {
      element.focus({ preventScroll: true });
      element.scrollIntoView({
        behavior: historyScrollBehavior(),
        block: "center",
        inline: "center",
      });
    }
    const timer = window.setTimeout(() => setFlash(null), 1600);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const closeDetail = () => {
    const hash = selected;
    setSelected(null);
    setPickedPath(null);
    if (hash !== null) {
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLElement>(`[data-commit="${hash}"]`)?.focus();
      });
    }
  };

  const focusCommit = (hash: string) => {
    const node = model.byHash.get(hash);
    if (node === undefined) return;
    const lineage = model.lineageOf.get(hash);
    if (lineage !== undefined) {
      setHiddenBranches((previous) => {
        if (!previous.has(lineage.key)) return previous;
        const next = new Set(previous);
        next.delete(lineage.key);
        return next;
      });
    }
    if (!view.hashes.has(hash)) onClearFilters();
    setPickedPath(assetPathOf(node.parsed));
    setSelected(hash);
    setFlash(hash);
  };

  const selectChain = (chain: ChainNode) => {
    const hash = chain.node.commit.hash;
    if (selected === hash) {
      setSelected(null);
      setPickedPath(null);
      return;
    }
    setSelected(hash);
    setPickedPath(chain.path === "" ? null : chain.path);
  };

  const selectRoot = (hash: string) => {
    if (selected === hash) {
      setSelected(null);
      setPickedPath(null);
      return;
    }
    setSelected(hash);
    setPickedPath(null);
  };

  const pickPath = (path: string) => {
    if (path === "") return;
    setPickedPath((previous) => (previous === path ? null : path));
  };

  const toggleBranch = (key: string) => {
    setHiddenBranches((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const filtering = query.trim() !== "" || kind !== "all" || !showMeta;
  const kinds = (Object.keys(kindCounts) as AssetKind[]).filter(
    (candidate) => kindCounts[candidate] > 0
  );
  const selectedNode = selected === null ? null : (model.byHash.get(selected) ?? null);
  const selectedRelations = selected === null ? [] : (model.relations.get(selected) ?? []);

  return (
    <div className="bg-background flex flex-1 flex-col rounded-xl border">
      <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1.5">
        <div className="relative shrink-0 @max-3xl:w-full">
          <Search
            aria-hidden
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
          />
          <Input
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={t("agent-sync.history.searchPlaceholder")}
            aria-label={t("agent-sync.history.searchPlaceholder")}
            className="h-8 w-full px-8 text-xs @3xl:w-80"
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

        <div className="flex flex-wrap items-center gap-1">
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

        <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-5" />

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

      <div className="short:gap-y-1 short:py-1 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2">
        <span className="text-muted-foreground text-[10px] font-semibold tracking-wide uppercase">
          {t("agent-sync.history.branchesLabel")}
        </span>
        <div className="short:flex-nowrap short:overflow-x-auto flex min-w-0 flex-wrap items-center gap-1.5">
          {board.columns.map((column) => (
            <BranchChip
              key={column.lineage.key}
              column={column}
              hidden={hiddenBranches.has(column.lineage.key)}
              onToggle={() => toggleBranch(column.lineage.key)}
              language={language}
              t={t}
            />
          ))}
        </div>
        <div className="short:gap-1 ml-auto flex flex-wrap items-center gap-1.5">
          <Select
            value={pickedPath ?? PATH_ALL}
            onValueChange={(value) => setPickedPath(value === PATH_ALL ? null : value)}
            disabled={paths.length === 0}
          >
            <SelectTrigger
              size="sm"
              className="short:w-26 short:px-2 h-7 w-44 text-xs"
              title={pickedPath ?? t("agent-sync.history.pathAll")}
              aria-label={t("agent-sync.history.pathLabel")}
            >
              <SelectValue placeholder={t("agent-sync.history.pathAll")}>
                <span className="truncate">{pickedPath ?? t("agent-sync.history.pathAll")}</span>
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={PATH_ALL}>{t("agent-sync.history.pathAll")}</SelectItem>
                {paths.map((path) => (
                  <SelectItem key={path} value={path}>
                    {path}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <FilterChip active={showWires} onClick={() => setShowWires((value) => !value)}>
            <GitFork className="size-3" />
            {t("agent-sync.history.forkLines")}
          </FilterChip>
          {showWires && (
            <>
              <span className="text-muted-foreground text-[10px] font-semibold tracking-wide uppercase">
                {t("agent-sync.history.endpoint")}
              </span>
              <FilterChip active={endpoint === "node"} onClick={() => setEndpoint("node")}>
                {t("agent-sync.history.endpointNode")}
              </FilterChip>
              <FilterChip active={endpoint === "card"} onClick={() => setEndpoint("card")}>
                {t("agent-sync.history.endpointCard")}
              </FilterChip>
            </>
          )}
        </div>
      </div>

      {/* A tall branch must scroll inside the board, not stretch the tab past its footer. */}
      <div className="min-h-64 flex-1 overflow-auto [contain:size]">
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
        ) : columns.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
            <span className="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-full">
              <GitBranch className="size-4" />
            </span>
            <p className="text-muted-foreground max-w-md text-sm">
              {t("agent-sync.history.allBranchesHidden")}
            </p>
            <Button variant="outline" size="sm" onClick={() => setHiddenBranches(new Set())}>
              {t("agent-sync.history.showAllBranches")}
            </Button>
          </div>
        ) : (
          <div className="relative w-max min-w-full">
            <div ref={contentRef} className="flex w-max min-w-full items-start gap-4 p-4">
              {columns.map((column) => (
                <BranchColumnView
                  key={column.lineage.key}
                  column={column}
                  warn={warnColumns.has(column.lineage.key)}
                  pickedPath={pickedPath}
                  selected={selected}
                  flash={flash}
                  onSelect={selectChain}
                  onSelectRoot={selectRoot}
                  onPickPath={pickPath}
                  onHover={setHover}
                  t={t}
                />
              ))}
            </div>
            {showWires && (
              <WireLayer
                board={board}
                hidden={hiddenBranches}
                endpoint={endpoint}
                contentRef={contentRef}
                pickedPath={pickedPath}
                hover={hover}
              />
            )}
          </div>
        )}
      </div>

      {selectedNode !== null ? (
        <CommitFooter
          node={selectedNode}
          relations={selectedRelations}
          byHash={model.byHash}
          t={t}
          language={language}
          onFocus={focusCommit}
          onClose={closeDetail}
        />
      ) : (
        <BoardSummary
          branches={columns.length}
          paths={paths.length}
          links={drawnWires}
          warnings={warnings}
          t={t}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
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

function LegendItem({
  event,
  color = "var(--muted-foreground)",
  children,
}: {
  event: CommitEvent;
  color?: string;
  children: ReactNode;
}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="flex size-3 items-center justify-center">
        <NodeMark event={event} color={color} />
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
  const board = useMemo(() => buildBoard(view, model), [view, model]);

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

  const clearFilters = () => {
    setQuery("");
    setKind("all");
    setShowMeta(true);
  };

  const refresh = () => {
    setTicket((value) => value + 1);
    status.refresh();
  };

  const showStatusLoading = status.loading && status.data === null;
  const showStatusError = status.error !== null && status.data === null;
  const busy = loading || status.loading;
  const hasCommits = commits !== null && commits.length > 0;

  return (
    <div className="short:gap-2 flex h-full flex-col gap-3">
      <header className="short:contents flex shrink-0 flex-col gap-1">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            <HistoryIcon aria-hidden className="size-4" />
            {t("agent-sync.history.title")}
            {commits !== null && (
              <span className="text-muted-foreground text-xs font-normal tabular-nums">
                {t("agent-sync.history.commitCount", { count: commits.length })}
              </span>
            )}
          </h2>
          <Button variant="outline" size="sm" onClick={refresh} disabled={busy}>
            <RefreshCw className={busy ? "animate-spin" : undefined} />
            {loading ? t("agent-sync.loading") : t("agent-sync.refresh")}
          </Button>
        </div>
        <div className="short:order-last flex shrink-0 flex-col gap-1">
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
              <LegendItem event="publish" color={EVENT_TONES.publish.mark}>
                {t("agent-sync.history.legendPublish")}
              </LegendItem>
              <LegendItem event="metaBump" color={EVENT_TONES.meta.mark}>
                {t("agent-sync.history.legendMeta")}
              </LegendItem>
              <LegendItem event="metaAgents" color={EVENT_TONES.agents.mark}>
                {t("agent-sync.history.legendAgents")}
              </LegendItem>
              <LegendItem event="fork" color={EVENT_TONES.fork.mark}>
                {t("agent-sync.history.legendFork")}
              </LegendItem>
              <LegendItem event="merge" color={EVENT_TONES.merge.mark}>
                {t("agent-sync.history.legendMerge")}
              </LegendItem>
              <LegendItem event="initStore">{t("agent-sync.history.legendInit")}</LegendItem>
              <span className="text-foreground inline-flex items-center gap-1.5">
                <AlertTriangle
                  aria-hidden
                  className="size-3 shrink-0 text-red-600 dark:text-red-400"
                />
                {t("agent-sync.history.legendWarning")}
              </span>
            </div>
          )}
        </div>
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
        <section className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm">
          <AlertTriangle className="size-4 shrink-0 text-red-600 dark:text-red-400" />
          <span className="text-foreground min-w-0 flex-1 break-words">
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
        <section className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm">
          <AlertTriangle className="size-4 shrink-0 text-red-600 dark:text-red-400" />
          <span className="text-foreground min-w-0 flex-1 break-words">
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
        <div className="flex flex-1 flex-col gap-2">
          {commits.length === 1 && (
            <p className="text-muted-foreground shrink-0 text-xs">
              {t("agent-sync.history.singleCommit")}
            </p>
          )}
          <BoardPanel
            model={model}
            view={view}
            board={board}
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
            onClearFilters={clearFilters}
          />
        </div>
      )}
    </div>
  );
}
