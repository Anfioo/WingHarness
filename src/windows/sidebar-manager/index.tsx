import {
  Component,
  createContext,
  createElement,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  DndContext,
  closestCenter,
  useDraggable,
  useDroppable,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  AlertTriangle,
  Ban,
  GitFork,
  Globe,
  GripVertical,
  Languages,
  Layers,
  Package,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { SidebarFeedback } from "@/components/sidebar-feedback";
import type {
  Link,
  PluginView,
  SidebarConfig,
  SidebarItem,
  SidebarLeafItem,
  SidebarText,
} from "@/commands";
import { IconPicker } from "@/components/icon-picker";
import { TitleBar } from "@/components/title-bar";
import { WindowFrame } from "@/components/window-frame";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useCustomIcons } from "@/hooks/use-custom-icons";
import { usePluginsStore } from "@/hooks/use-plugins-store";
import { useSidebarStore } from "@/hooks/use-sidebar-store";
import { useBrowserLinks } from "@/hooks/use-browser-links";
import {
  DEFAULT_LANGUAGE_PAIR,
  LANGUAGES,
  languageNativeName,
  normalizeLanguage,
  type LanguageCode,
} from "@/i18n/languages";
import {
  appRoutes,
  localizeRoute,
  sidebarNavFor,
  type AppRoute,
  type AppRouteIcon,
} from "@/lib/app-routes";
import { resolveIcon } from "@/lib/icon-set";
import {
  ensureLocalizedDefaults,
  localizedText,
  placedIds,
  placedLinkIds,
  pluginItemId,
  pluginTagline,
  routeItemId,
  sidebarReady,
} from "@/lib/sidebar-config";
import { cn } from "@/lib/utils";

/**
 * Drag ids are namespaced: groups and entries sit in the same {@link DndContext},
 * and a box is a drop target rather than something that moves. The prefixes are
 * parsed back in `onDragEnd`.
 */
const GROUP_SORT = "grp:";
const ITEM_SORT = "itm:";
const BOX = "box:";

/** Droppable key for the two lists that sit outside the saved layout. */
const OTHER_BOX = "other";
const POOL_BOX = "pool";

const sortGroupId = (id: string) => `${GROUP_SORT}${id}`;
const sortItemId = (id: string) => `${ITEM_SORT}${id}`;
const boxId = (key: string) => `${BOX}${key}`;
const groupBox = (id: string) => `group:${id}`;
const parentBox = (id: string) => `parent:${id}`;
/** A group's title row: dropping there puts an entry first in that group. */
const headBox = (id: string) => `head:${id}`;

/** Where a dragged entry would land. */
interface DropTarget {
  /** `group:<id>`, `parent:<id>`, `other`, or `pool`. */
  box: string;
  index: number;
}

/** What kind of thing is being dragged. */
type DragKind = "group" | "parent" | "leaf";

/** The landing spot under the pointer, used to draw the drag-time markers. */
interface DropPreview {
  /** The target box, or `null` while the groups themselves are reordered. */
  box: string | null;
  /** The group highlighted during a group reorder. */
  groupId: string | null;
  /** Where the marker is drawn among the box's current entries. */
  insertAt: number;
  /** The box refuses the entry: a parent cannot become a second-level entry. */
  invalid: boolean;
  /** The box the entry already sits in — dnd-kit opens its gap there already. */
  from: string | null;
}

interface DragState {
  kind: DragKind | null;
  preview: DropPreview | null;
}

/**
 * The drag-time state the lists read to draw their markers. It is derived from
 * the same `dropTarget` resolution the drop itself uses, so a marker can never
 * promise a landing spot the drop would not honour.
 */
const DragStateContext = createContext<DragState>({ kind: null, preview: null });

function samePreview(a: DropPreview | null, b: DropPreview | null) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.box === b.box &&
    a.groupId === b.groupId &&
    a.insertAt === b.insertAt &&
    a.invalid === b.invalid &&
    a.from === b.from
  );
}

/** What kind of thing an id being dragged stands for. */
function dragKindOf(config: SidebarConfig, activeId: string): DragKind | null {
  if (activeId.startsWith(GROUP_SORT)) return "group";
  if (!activeId.startsWith(ITEM_SORT)) return null;
  const item = findItem(config, activeId.slice(ITEM_SORT.length));
  if (!item) return "leaf";
  return item.kind === "parent" ? "parent" : "leaf";
}

/** The route, plugin, bookmark, and custom-icon tables the board labels entries from. */
interface Catalog {
  routes: Map<string, AppRoute>;
  plugins: Map<string, PluginView>;
  /** Bookmark bodies from `links.json`, read-only — the manager never writes it. */
  links: Map<string, Link>;
  /** Custom SVGs from the icons folder, by file stem. */
  custom: Map<string, AppRouteIcon>;
}

/** What the dialog is asking for. */
type Draft =
  | { mode: "newGroup" }
  | { mode: "renameGroup"; id: string; name: string }
  | { mode: "deleteGroup"; id: string; name: string }
  | { mode: "newParent"; groupId: string }
  /**
   * A menu entry or a parent. A parent's name is required; a leaf's is an
   * override, so leaving it empty keeps the page's own name. A leaf also edits
   * the page header's two lines.
   */
  | { mode: "editItem"; id: string; parent: boolean };

let idCounter = 0;
const newId = (prefix: string) => `${prefix}:${Date.now().toString(36)}${idCounter++}`;

/** The entries stored in a box; empty for the two boxes outside the layout. */
function boxItems(config: SidebarConfig, box: string): SidebarItem[] | null {
  if (box === OTHER_BOX || box === POOL_BOX) return [];
  // A group's title row holds the same entries as the group itself.
  if (box.startsWith("group:") || box.startsWith("head:")) {
    const group = config.groups.find(
      (item) => groupBox(item.id) === box || headBox(item.id) === box
    );
    return group ? group.items : null;
  }
  if (box.startsWith("parent:")) {
    for (const group of config.groups) {
      for (const item of group.items) {
        if (item.kind === "parent" && parentBox(item.id) === box) return item.children;
      }
    }
    return null;
  }
  return null;
}

/** Which box an entry is in, and where. */
function locate(config: SidebarConfig, itemId: string): DropTarget | null {
  for (const group of config.groups) {
    const index = group.items.findIndex((item) => item.id === itemId);
    if (index >= 0) return { box: groupBox(group.id), index };

    for (const item of group.items) {
      if (item.kind !== "parent") continue;
      const childIndex = item.children.findIndex((child) => child.id === itemId);
      if (childIndex >= 0) return { box: parentBox(item.id), index: childIndex };
    }
  }
  return null;
}

/** Resolves whatever sits under the pointer to a place in the layout. */
function dropTarget(config: SidebarConfig, overId: string): DropTarget | null {
  if (overId.startsWith(BOX)) {
    const box = overId.slice(BOX.length);
    const items = boxItems(config, box);
    if (!items) return null;
    // A title row means "first in the group"; the rest of the box means "last".
    return { box, index: box.startsWith("head:") ? 0 : items.length };
  }
  if (overId.startsWith(ITEM_SORT)) {
    return locate(config, overId.slice(ITEM_SORT.length));
  }
  if (overId.startsWith(GROUP_SORT)) {
    const id = overId.slice(GROUP_SORT.length);
    const group = config.groups.find((item) => item.id === id);
    return group ? { box: groupBox(id), index: group.items.length } : null;
  }
  return null;
}

/** The group an id sits in, wherever the id points. */
function groupOf(config: SidebarConfig, overId: string): string | null {
  if (overId.startsWith(GROUP_SORT)) {
    const id = overId.slice(GROUP_SORT.length);
    return config.groups.some((group) => group.id === id) ? id : null;
  }

  if (overId.startsWith(ITEM_SORT)) {
    const placed = locate(config, overId.slice(ITEM_SORT.length));
    if (!placed) return null;
    if (placed.box.startsWith("group:")) return placed.box.slice("group:".length);
    if (!placed.box.startsWith("parent:")) return null;

    const parentId = placed.box.slice("parent:".length);
    const owner = config.groups.find((group) =>
      group.items.some((item) => item.kind === "parent" && item.id === parentId)
    );
    return owner?.id ?? null;
  }

  if (overId.startsWith(BOX)) {
    const box = overId.slice(BOX.length);
    if (box.startsWith("group:")) return box.slice("group:".length);
    if (box.startsWith("head:")) return box.slice("head:".length);
    if (!box.startsWith("parent:")) return null;

    const parentId = box.slice("parent:".length);
    const owner = config.groups.find((group) =>
      group.items.some((item) => item.kind === "parent" && item.id === parentId)
    );
    return owner?.id ?? null;
  }

  return null;
}

/** Keeps every parent's default child pointing at one of its own entries. */
function normalizeDefaults(config: SidebarConfig): SidebarConfig {
  for (const group of config.groups) {
    for (const item of group.items) {
      if (item.kind !== "parent") continue;
      const ids = item.children.map((child) => child.id);
      if (!item.defaultChild || !ids.includes(item.defaultChild)) {
        item.defaultChild = ids[0] ?? null;
      }
    }
  }
  return config;
}

/**
 * Moves an entry to a box, or out of the layout when the box is one of the two
 * lists at the bottom.
 *
 * Returns `null` for a move that has no meaning: a parent cannot become a
 * second-level entry.
 */
function moveItem(config: SidebarConfig, itemId: string, target: DropTarget): SidebarConfig | null {
  const source = locate(config, itemId);
  if (!source) return null;

  const sourceItems = boxItems(config, source.box);
  if (!sourceItems) return null;
  const item = sourceItems[source.index];
  if (!item) return null;

  if (item.kind === "parent" && target.box.startsWith("parent:")) return null;

  if (source.box === target.box) {
    if (source.index === target.index) return config;
    const reordered = arrayMove(sourceItems, source.index, target.index);
    sourceItems.splice(0, sourceItems.length, ...reordered);
    return config;
  }

  sourceItems.splice(source.index, 1);

  if (target.box === OTHER_BOX || target.box === POOL_BOX) return normalizeDefaults(config);

  const targetItems = boxItems(config, target.box);
  if (!targetItems) return null;

  targetItems.splice(Math.min(target.index, targetItems.length), 0, item);
  return normalizeDefaults(config);
}

/** Adds an entry that is not in the layout yet — one from 其他 or the pool. */
function insertLeaf(
  config: SidebarConfig,
  leaf: SidebarLeafItem,
  target: DropTarget
): SidebarConfig | null {
  if (target.box === OTHER_BOX || target.box === POOL_BOX) return null;
  const targetItems = boxItems(config, target.box);
  if (!targetItems) return null;

  targetItems.splice(Math.min(target.index, targetItems.length), 0, leaf);
  return normalizeDefaults(config);
}

function labelOf(item: SidebarItem, catalog: Catalog, language?: string): string {
  if (item.kind === "parent") return localizedText(item.name, language) ?? item.id;
  const label = localizedText(item.label, language);
  if (item.kind === "route") {
    return label ?? catalog.routes.get(item.route)?.navLabel ?? item.route;
  }
  if (item.kind === "link") {
    const link = catalog.links.get(item.link);
    return label ?? link?.label ?? link?.url ?? item.link;
  }
  return label ?? catalog.plugins.get(item.plugin)?.name ?? item.plugin;
}

/**
 * The wording a leaf falls back to, which the dialog shows as placeholders: the
 * page's own name and header lines in the requested language, or a plugin's
 * manifest.
 */
function leafDefaults(item: SidebarItem | null, catalog: Catalog, language: string) {
  if (!item || item.kind === "parent") return { name: "", scope: "", notes: "" };

  if (item.kind === "route") {
    const route = sidebarNavFor(language).routes[item.route];
    return {
      name: route?.navLabel ?? "",
      scope: route?.scope ?? "",
      notes: route?.description ?? "",
    };
  }

  if (item.kind === "link") {
    const link = catalog.links.get(item.link);
    const url = link?.url ?? "";
    return { name: link ? link.label || url : "", scope: url, notes: "" };
  }

  const plugin = catalog.plugins.get(item.plugin);
  return {
    name: plugin?.name ?? "",
    scope: plugin ? pluginTagline(plugin) : "",
    notes: plugin?.description ?? "",
  };
}

/** The icon an entry falls back to: the page's own, or a parent's default child's. */
function defaultIcon(item: SidebarItem, catalog: Catalog): AppRouteIcon {
  if (item.kind === "parent") {
    const child = item.children.find((entry) => entry.id === item.defaultChild) ?? item.children[0];
    return child ? defaultIcon(child, catalog) : Layers;
  }
  if (item.kind === "route") return catalog.routes.get(item.route)?.icon ?? Package;
  if (item.kind === "link") return Globe;
  return Package;
}

/** The icon an entry is drawn with: the chosen one, else the fallback above. */
function iconOf(item: SidebarItem, catalog: Catalog): AppRouteIcon {
  return resolveIcon(item.icon, catalog.custom) ?? defaultIcon(item, catalog);
}

/**
 * Keeps a bad record from blanking the whole window: a frameless window whose
 * tree unmounts reads as "opened then vanished" rather than as a crash.
 */
class RenderGuard extends Component<
  { message: string; retry: string; children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error("The sidebar manager failed to render:", error);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div role="alert" className="text-foreground flex items-start gap-2 p-4 text-sm">
        <AlertTriangle className="size-4 shrink-0" />
        <div className="min-w-0 space-y-1">
          <div className="font-medium">{this.props.message}</div>
          <Button variant="outline" size="sm" onClick={() => this.setState({ error: null })}>
            {this.props.retry}
          </Button>
        </div>
      </div>
    );
  }
}

export default function SidebarManagerWindow() {
  const { t } = useAppTranslation();
  const { config, failed } = useSidebarStore();
  const [dragging, setDragging] = useState(false);
  const [editing, setEditing] = useState(false);

  return (
    <WindowFrame
      titleBar={
        <TitleBar
          closeOnEscape={!dragging && !editing}
          title={t("sidebarManager.title")}
          showPin
          showMaximize
        />
      }
      contentClassName="flex flex-1 flex-col overflow-hidden"
    >
      <SidebarFeedback />
      <RenderGuard retry={t("shell.retry")} message={t("shell.renderFailed")}>
        {config ? (
          <ManagerBody config={config} onDragging={setDragging} onEditing={setEditing} />
        ) : (
          !failed && (
            <div className="space-y-3 p-4">
              <Skeleton className="h-6 w-40" />
              <Skeleton className="h-24 w-full rounded-lg" />
              <Skeleton className="h-24 w-full rounded-lg" />
            </div>
          )
        )}
      </RenderGuard>
    </WindowFrame>
  );
}

function ManagerBody({
  config,
  onDragging,
  onEditing,
}: {
  config: SidebarConfig;
  onDragging: (active: boolean) => void;
  onEditing: (active: boolean) => void;
}) {
  const { t, language } = useAppTranslation();
  const { plugins: packages } = usePluginsStore();
  const { byName: customIcons } = useCustomIcons();
  const { links } = useBrowserLinks();
  const { save } = useSidebarStore();

  const routes = useMemo(
    () => appRoutes.map((route) => localizeRoute(route, language)),
    [language]
  );
  const catalog = useMemo<Catalog>(
    () => ({
      routes: new Map(routes.map((route) => [route.id, route])),
      plugins: new Map(packages.map((plugin) => [plugin.id, plugin])),
      links: new Map(links.map((link) => [link.id, link])),
      custom: customIcons,
    }),
    [routes, packages, customIcons, links]
  );

  const placed = useMemo(() => placedIds(config), [config]);
  const placedLinks = useMemo(() => placedLinkIds(config), [config]);
  const unplacedRoutes = useMemo(
    () => routes.filter((route) => !placed.routes.has(route.id)),
    [routes, placed]
  );
  const tabPlugins = useMemo(
    () => packages.filter((plugin) => sidebarReady(plugin) && !placed.plugins.has(plugin.id)),
    [packages, placed]
  );
  // A failed read leaves `links` empty, which simply makes every bookmark entry
  // look unplaced here — the manager never surfaces that as an error.
  const unplacedLinks = useMemo(
    () => links.filter((link) => !placedLinks.has(link.id)),
    [links, placedLinks]
  );

  const [draft, setDraft] = useState<Draft | null>(null);
  const [text, setText] = useState<SidebarText>({});
  const [icon, setIcon] = useState<string | null>(null);
  const [iconColor, setIconColor] = useState<string | null>(null);
  const [scope, setScope] = useState<SidebarText>({});
  const [notes, setNotes] = useState<SidebarText>({});
  // The main input always shows the current app language; the icon beside it
  // opens a dialog with the configured language pair written to sidebar.json.
  const currentLang = normalizeLanguage(language);
  const [mappingField, setMappingField] = useState<"name" | "scope" | "notes" | null>(null);
  const pair = useMemo<[LanguageCode, LanguageCode]>(() => {
    const stored = config.languagePair;
    if (!stored || stored.length !== 2) return DEFAULT_LANGUAGE_PAIR;
    return [normalizeLanguage(stored[0]), normalizeLanguage(stored[1])];
  }, [config.languagePair]);
  const nameValue = text[currentLang] ?? "";
  const scopeValue = scope[currentLang] ?? "";
  const notesValue = notes[currentLang] ?? "";
  const setNameValue = (value: string) =>
    setText((current) => ({ ...current, [currentLang]: value }));
  const setScopeValue = (value: string) =>
    setScope((current) => ({ ...current, [currentLang]: value }));
  const setNotesValue = (value: string) =>
    setNotes((current) => ({ ...current, [currentLang]: value }));
  const [drag, setDrag] = useState<DragState>({ kind: null, preview: null });
  const cacheId = useId();
  useEffect(() => {
    onEditing(draft !== null);
  }, [draft, onEditing]);

  const locked = useRef(false);
  const [status, setStatus] = useState<"saving" | "saveFailed" | "syncFailed" | null>(null);
  const busy = status === "saving";
  const source = useRef<HTMLElement | null>(null);
  const addGroup = useRef<HTMLButtonElement>(null);
  const openDraft = (next: Draft) => {
    if (locked.current) return;
    source.current = document.activeElement as HTMLElement;
    setStatus(null);
    setDraft(next);
  };
  const commit = useCallback(
    async (mutate: (current: SidebarConfig) => SidebarConfig | null) => {
      if (locked.current) return false;
      const next = mutate(structuredClone(config));
      if (!next) return false;
      // Missing language values fall back to the built-in wording, so a cleared
      // field restores that language's default instead of blanking the row.
      ensureLocalizedDefaults(next);
      const previous = document.activeElement;
      locked.current = true;
      setStatus("saving");
      try {
        const notified = await save(next);
        setStatus(notified ? null : "syncFailed");
        return true;
      } catch (error) {
        console.error("Failed to save the sidebar layout:", error);
        setStatus("saveFailed");
        return false;
      } finally {
        locked.current = false;
        requestAnimationFrame(() => {
          if (
            document.activeElement === document.body &&
            previous instanceof HTMLElement &&
            previous.isConnected
          )
            previous.focus({ preventScroll: true });
        });
      }
    },
    [config, save]
  );
  /** Switches which language one side of the translation dialog edits. */
  const setPairLanguage = (slot: 0 | 1, code: LanguageCode) => {
    const [first, second] = pair;
    // Picking the other side's language swaps the pair instead of showing the
    // same language twice.
    const next: [LanguageCode, LanguageCode] =
      slot === 0
        ? code === second
          ? [code, first]
          : [code, second]
        : code === first
          ? [second, code]
          : [first, code];
    void commit((current) => {
      current.languagePair = next;
      return current;
    });
  };
  const feedback = (retryable = false) =>
    status ? (
      <div
        className="text-foreground flex flex-wrap items-center gap-2 text-xs"
        role={status === "saveFailed" ? "alert" : "status"}
      >
        {!busy && <AlertTriangle className="size-4 shrink-0" />}
        <span>{t(`shell.${status}`)}</span>
        {retryable && status === "saveFailed" && (
          <Button type="submit" variant="outline" size="sm" disabled={busy}>
            {t("shell.retry")}
          </Button>
        )}
      </div>
    ) : null;

  const finishDrag = (id: string) => {
    onDragging(false);
    setDrag({ kind: null, preview: null });
    requestAnimationFrame(() => (document.getElementById(id) ?? addGroup.current)?.focus());
  };
  const handleDragStart = (event: DragStartEvent) => {
    onDragging(true);
    setDrag({ kind: dragKindOf(config, String(event.active.id)), preview: null });
  };

  /** Mirrors `handleDragEnd`'s resolution so the markers match the real drop. */
  const handleDragOver = (event: DragOverEvent) => {
    const activeId = String(event.active.id);
    const kind = dragKindOf(config, activeId);
    const over = event.over;

    if (!kind || !over) {
      setDrag((state) => (state.preview ? { ...state, preview: null } : state));
      return;
    }

    const overId = String(over.id);

    if (kind === "group") {
      const groupId = groupOf(config, overId);
      const next: DropPreview | null = groupId
        ? { box: null, groupId, insertAt: 0, invalid: false, from: null }
        : null;
      setDrag((state) => (samePreview(state.preview, next) ? state : { kind, preview: next }));
      return;
    }

    const target = dropTarget(config, overId);
    if (!target) {
      setDrag((state) => (state.preview ? { ...state, preview: null } : state));
      return;
    }

    const items = boxItems(config, target.box) ?? [];
    const source = locate(config, activeId.slice(ITEM_SORT.length));
    // The landing index inside the target box: `moveItem` inserts at this
    // position (or `arrayMove`s to it within the same box), so the status line
    // and the marker both name where the entry actually ends up.
    const insertAt = Math.min(target.index, items.length);

    const next: DropPreview = {
      box: target.box,
      groupId: null,
      insertAt,
      invalid: kind === "parent" && target.box.startsWith("parent:"),
      from: source?.box ?? null,
    };
    setDrag((state) => (samePreview(state.preview, next) ? state : { kind, preview: next }));
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    setDrag({ kind: null, preview: null });
    try {
      const { active, over } = event;
      if (!over) return;

      const activeId = String(active.id);
      const overId = String(over.id);
      if (activeId === overId) return;

      if (activeId.startsWith(GROUP_SORT)) {
        const from = config.groups.findIndex(
          (group) => group.id === activeId.slice(GROUP_SORT.length)
        );
        // A group dragged over an entry inside another group still means "move it
        // there", so the target group is resolved from whatever was hit.
        const overGroup = groupOf(config, overId);
        const to = overGroup ? config.groups.findIndex((group) => group.id === overGroup) : -1;
        if (from < 0 || to < 0 || from === to) return;

        await commit((current) => {
          current.groups = arrayMove(current.groups, from, to);
          return current;
        });
        return;
      }

      if (!activeId.startsWith(ITEM_SORT)) return;
      const itemId = activeId.slice(ITEM_SORT.length);
      const target = dropTarget(config, overId);
      if (!target) return;

      const source = locate(config, itemId);
      if (source) {
        await commit((current) => moveItem(current, itemId, target));
        return;
      }

      // Not in the layout: an entry dragged in from 其他 or from the pool.
      const leaf = leafFor(itemId, unplacedRoutes, tabPlugins, unplacedLinks);
      if (!leaf) return;
      await commit((current) => insertLeaf(current, leaf, target));
    } finally {
      finishDrag(String(event.active.id));
    }
  };

  const resetFields = () => {
    setText({});
    setScope({});
    setNotes({});
  };

  const openNewGroup = () => {
    resetFields();
    setIcon(null);
    setIconColor(null);
    openDraft({ mode: "newGroup" });
  };

  const openNewParent = (groupId: string) => {
    resetFields();
    setIcon(null);
    setIconColor(null);
    openDraft({ mode: "newParent", groupId });
  };

  const openRenameGroup = (id: string) => {
    const group = config.groups.find((item) => item.id === id);
    if (!group) return;
    resetFields();
    setText({ ...group.name });
    openDraft({ mode: "renameGroup", id, name: localizedText(group.name, language) ?? group.id });
  };

  /** Any entry or parent: the dialog edits its name, icon, and header text. */
  const openEditItem = (id: string) => {
    const item = findItem(config, id);
    if (!item) return;
    resetFields();

    setText(item.kind === "parent" ? { ...item.name } : { ...(item.label ?? {}) });
    setIcon(item.icon ?? null);
    setIconColor(item.iconColor ?? null);
    // Bookmark entries carry only a name; route and plugin entries also edit
    // the page header's two lines.
    const hasHeader = item.kind === "route" || item.kind === "plugin";
    setScope(hasHeader ? { ...(item.scope ?? {}) } : {});
    setNotes(hasHeader ? { ...(item.notes ?? {}) } : {});
    openDraft({ mode: "editItem", id, parent: item.kind === "parent" });
  };

  const submitDraft = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;

    if (draft.mode === "deleteGroup") {
      const index = config.groups.findIndex((group) => group.id === draft.id);
      const neighbor = config.groups[index + 1] ?? config.groups[index - 1];
      const saved = await commit((current) => {
        current.groups = current.groups.filter((group) => group.id !== draft.id);
        return current;
      });
      if (saved) {
        source.current = neighbor
          ? document.getElementById(sortGroupId(neighbor.id))
          : addGroup.current;
        setDraft(null);
      }
      return;
    }

    const cleanMap = (map: SidebarText): SidebarText | null => {
      const entries = Object.entries(map)
        .map(([code, value]) => [code, value.trim()] as const)
        .filter(([, value]) => value.length > 0);
      return entries.length > 0 ? Object.fromEntries(entries) : null;
    };
    const nameMap = cleanMap(text);
    const scopeMap = cleanMap(scope);
    const notesMap = cleanMap(notes);

    const saved = await commit((current) => {
      if (draft.mode === "newGroup") {
        if (!nameMap) return null;
        current.groups.push({ id: newId("group"), name: nameMap, items: [] });
      } else if (draft.mode === "renameGroup") {
        if (!nameMap) return null;
        const group = current.groups.find((item) => item.id === draft.id);
        if (!group) return null;
        group.name = nameMap;
      } else if (draft.mode === "newParent") {
        if (!nameMap) return null;
        const group = current.groups.find((item) => item.id === draft.groupId);
        if (!group) return null;
        group.items.push({
          kind: "parent",
          id: newId("parent"),
          name: nameMap,
          icon: null,
          iconColor: null,
          defaultChild: null,
          children: [],
        });
      } else {
        const item = findItem(current, draft.id);
        if (!item) return null;

        if (item.kind === "parent") {
          if (!nameMap) return null;
          item.name = nameMap;
        } else if (item.kind === "link") {
          item.label = nameMap;
        } else {
          // An empty map is "no override"; ensureLocalizedDefaults then restores
          // the built-in wording for every language.
          item.label = nameMap;
          item.scope = scopeMap;
          item.notes = notesMap;
        }
        item.icon = icon;
        item.iconColor = iconColor;
      }
      return current;
    });

    if (saved) setDraft(null);
  };

  const defaultChild = (parentId: string, childId: string) => {
    commit((current) => {
      const parent = findParent(current, parentId);
      if (!parent) return null;
      parent.defaultChild = childId;
      return current;
    });
  };

  const removeParent = async (parentId: string) => {
    const owner = config.groups.find((group) =>
      group.items.some((item) => item.kind === "parent" && item.id === parentId)
    );
    const saved = await commit((current) => {
      for (const group of current.groups) {
        const index = group.items.findIndex(
          (item) => item.kind === "parent" && item.id === parentId
        );
        if (index < 0) continue;
        const parent = group.items[index];
        if (parent.kind !== "parent") continue;
        // The children stay where the menu was, rather than vanishing with it.
        group.items.splice(index, 1, ...parent.children);
        return normalizeDefaults(current);
      }
      return null;
    });
    if (saved) {
      const target = owner ? document.getElementById(sortGroupId(owner.id)) : addGroup.current;
      source.current = target;
      target?.focus();
    }
  };
  const editedItem = draft?.mode === "editItem" ? findItem(config, draft.id) : null;
  const iconFallback = editedItem ? defaultIcon(editedItem, catalog) : Package;
  const defaults = leafDefaults(editedItem, catalog, currentLang);
  // A parent needs a name; a leaf's name is an override and may be cleared.
  const requiresName =
    draft !== null && draft.mode !== "deleteGroup" && (draft.mode !== "editItem" || draft.parent);
  const hasName = Object.values(text).some((value) => value.trim().length > 0);

  const preview = drag.preview;
  const describeTarget = () => {
    if (!preview) return t("shell.dragKeys");
    if (preview.invalid) return t("shell.invalid");
    const { box, groupId } = preview;
    if (box === OTHER_BOX || box === POOL_BOX)
      return t("shell.outside", {
        name: t(box === OTHER_BOX ? "sidebarManager.other" : "sidebarManager.pool"),
      });
    const group = config.groups.find(
      (g) => g.id === groupId || box === groupBox(g.id) || box === headBox(g.id)
    );
    const parent = box?.startsWith("parent:")
      ? findParent(config, box.slice("parent:".length))
      : null;
    const name =
      localizedText(group?.name, language) ?? localizedText(parent?.name, language) ?? null;
    if (!name) return t("shell.dragKeys");
    const n = groupId ? config.groups.findIndex((g) => g.id === groupId) + 1 : preview.insertAt + 1;
    return t("shell.position", { name, n });
  };
  const help = (
    <div className="text-muted-foreground flex flex-col gap-1 text-xs">
      <p>{t("sidebarManager.description")}</p>
      <p>{t("sidebarManager.help")}</p>
    </div>
  );
  return (
    <div data-sidebar-dragging={drag.kind || undefined} className="flex min-h-0 flex-1 flex-col">
      <div className="border-border shrink-0 border-b px-4 py-3">
        {!drag.kind && <div className="[@media(max-height:32rem)]:hidden">{help}</div>}
        <div role="status" className="flex items-center gap-1 text-xs wrap-anywhere">
          {drag.kind && (
            <>
              {preview?.invalid && <Ban className="size-4 shrink-0" />}
              {describeTarget()}
            </>
          )}
        </div>
        {!draft && feedback()}
        <div className="flex items-center justify-between gap-3 pt-2">
          <div className="min-w-0">
            <Label htmlFor={cacheId} className="text-sm font-medium">
              {t("sidebarManager.cachePages")}
            </Label>
            <p className="text-muted-foreground text-xs">{t("sidebarManager.cachePagesHint")}</p>
          </div>
          <Switch
            id={cacheId}
            disabled={busy}
            checked={config.cachePages ?? false}
            onCheckedChange={(checked) =>
              commit((current) => {
                current.cachePages = checked;
                return current;
              })
            }
          />
        </div>
      </div>

      <div inert={busy} className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
        <div className="hidden [@media(max-height:32rem)]:block">{help}</div>
        <div className="flex items-center gap-2">
          <Button ref={addGroup} type="button" size="sm" onClick={openNewGroup}>
            <Plus className="size-3.5" />
            {t("sidebarManager.addGroup")}
          </Button>
          <span className="text-muted-foreground ml-auto text-xs">
            {t("sidebarManager.groupCount", { n: config.groups.length })}
          </span>
        </div>

        <DndContext
          collisionDetection={closestCenter}
          onDragStart={handleDragStart}
          onDragOver={handleDragOver}
          onDragEnd={handleDragEnd}
          onDragCancel={({ active }) => finishDrag(String(active.id))}
          accessibility={{
            restoreFocus: false,
            screenReaderInstructions: { draggable: t("shell.dragKeys") },
            announcements: {
              onDragStart: () => undefined,
              onDragOver: () => undefined,
              onDragCancel: () => t("shell.cancelled"),
              onDragEnd: ({ over }) =>
                t(!over || preview?.invalid ? "shell.cancelled" : "shell.dropped"),
            },
          }}
        >
          <DragStateContext.Provider value={drag}>
            <SortableContext
              items={config.groups.map((group) => sortGroupId(group.id))}
              strategy={verticalListSortingStrategy}
            >
              <div className="space-y-3">
                {config.groups.map((group) => (
                  <GroupCard
                    key={group.id}
                    group={group}
                    catalog={catalog}
                    onRename={() => openRenameGroup(group.id)}
                    onDelete={() =>
                      openDraft({
                        mode: "deleteGroup",
                        id: group.id,
                        name: localizedText(group.name, language) ?? group.id,
                      })
                    }
                    onAddParent={() => openNewParent(group.id)}
                    onEdit={openEditItem}
                    onRemoveParent={removeParent}
                    onDefaultChild={defaultChild}
                  />
                ))}
              </div>
            </SortableContext>

            <div className="mt-3 space-y-3">
              <OutsideCard
                box={OTHER_BOX}
                title={t("sidebarManager.other")}
                hint={t("sidebarManager.otherHint")}
                empty={t("sidebarManager.otherEmpty")}
              >
                {[
                  ...unplacedRoutes.map((route) => (
                    <DraggableRow
                      key={routeItemId(route.id)}
                      // The `itm:` prefix is what makes `onDragEnd` treat the row as
                      // an entry at all; the id behind it stays the layout id.
                      id={sortItemId(routeItemId(route.id))}
                      label={route.navLabel}
                      icon={route.icon}
                    />
                  )),
                  ...unplacedLinks.map((link) => (
                    <DraggableRow
                      key={`link:${link.id}`}
                      id={sortItemId(`link:${link.id}`)}
                      label={link.label || link.url}
                      icon={Globe}
                    />
                  )),
                ]}
              </OutsideCard>

              <OutsideCard
                box={POOL_BOX}
                title={t("sidebarManager.pool")}
                hint={t("sidebarManager.poolHint")}
                empty={t("sidebarManager.poolEmpty")}
              >
                {tabPlugins.map((plugin) => (
                  <DraggableRow
                    key={pluginItemId(plugin.id)}
                    id={sortItemId(pluginItemId(plugin.id))}
                    label={plugin.name}
                    icon={Package}
                  />
                ))}
              </OutsideCard>
            </div>
          </DragStateContext.Provider>
        </DndContext>
      </div>

      <Dialog
        open={draft !== null}
        onOpenChange={(open) => {
          if (!open && !locked.current) {
            setStatus(null);
            setDraft(null);
            setMappingField(null);
          }
        }}
      >
        <DialogContent
          showCloseButton={!busy}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (source.current?.isConnected ? source.current : addGroup.current)?.focus();
          }}
          className="flex! max-h-[calc(100dvh-2rem)] flex-col overflow-y-auto"
        >
          <form
            onSubmit={submitDraft}
            aria-busy={busy}
            className="flex min-h-0 flex-col gap-4 [@media(max-height:22rem)]:shrink-0"
          >
            <DialogHeader className="shrink-0 wrap-anywhere">
              <DialogTitle>{draftTitle(draft, t)}</DialogTitle>
              {draft?.mode === "deleteGroup" && (
                <DialogDescription>
                  {t("sidebarManager.deleteGroupConfirm", { name: draft.name })}
                </DialogDescription>
              )}
            </DialogHeader>

            {draft?.mode !== "deleteGroup" && (
              <div
                inert={busy}
                className="min-h-0 space-y-3 overflow-y-auto p-1 [@media(max-height:22rem)]:shrink-0"
              >
                <div className="space-y-1.5">
                  <Label htmlFor="sidebar-entry-name" className="flex items-center gap-1.5">
                    {t("sidebarNav.labelFields.name")}
                    <LanguageButton current={currentLang} onOpen={() => setMappingField("name")} />
                  </Label>
                  <Input
                    id="sidebar-entry-name"
                    autoFocus
                    value={nameValue}
                    onChange={(event) => setNameValue(event.target.value)}
                    placeholder={defaults.name || t("sidebarManager.namePlaceholder")}
                  />
                  {draft?.mode === "editItem" && !draft.parent && (
                    <p className="text-muted-foreground text-xs">
                      {t("sidebarNav.labelFields.nameHint")}
                    </p>
                  )}
                </div>

                {draft?.mode === "editItem" && (
                  <div className="space-y-1.5">
                    <Label>{t("sidebarManager.icon")}</Label>
                    <IconPicker
                      value={icon}
                      color={iconColor}
                      onChange={setIcon}
                      onColorChange={setIconColor}
                      fallback={iconFallback}
                    />
                  </div>
                )}

                {/* A bookmark has no page header, and its URL belongs to the
                    browser page, so only its name and icon are editable here. */}
                {draft?.mode === "editItem" && !draft.parent && editedItem?.kind !== "link" && (
                  <>
                    <div className="space-y-1.5">
                      <Label htmlFor="sidebar-entry-scope" className="flex items-center gap-1.5">
                        {t("sidebarNav.labelFields.scope")}
                        <LanguageButton
                          current={currentLang}
                          onOpen={() => setMappingField("scope")}
                        />
                      </Label>
                      <Input
                        id="sidebar-entry-scope"
                        value={scopeValue}
                        onChange={(event) => setScopeValue(event.target.value)}
                        placeholder={defaults.scope}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="sidebar-entry-notes" className="flex items-center gap-1.5">
                        {t("sidebarNav.labelFields.notes")}
                        <LanguageButton
                          current={currentLang}
                          onOpen={() => setMappingField("notes")}
                        />
                      </Label>
                      <Textarea
                        id="sidebar-entry-notes"
                        rows={5}
                        value={notesValue}
                        onChange={(event) => setNotesValue(event.target.value)}
                        placeholder={defaults.notes}
                      />
                      <p className="text-muted-foreground text-xs">
                        {t("sidebarNav.labelFields.textHint")}
                      </p>
                    </div>
                  </>
                )}
              </div>
            )}

            {feedback(true)}
            <DialogFooter className="shrink-0">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setStatus(null);
                  setDraft(null);
                }}
              >
                {t("sidebarManager.cancel")}
              </Button>
              {draft?.mode === "deleteGroup" ? (
                <Button type="submit" disabled={busy} variant="destructive" className="min-w-24">
                  {busy ? t("shell.saving") : t("sidebarManager.deleteGroup")}
                </Button>
              ) : (
                <Button
                  type="submit"
                  disabled={busy || (requiresName && !hasName)}
                  className="min-w-24"
                >
                  {busy ? t("shell.saving") : t("sidebarManager.save")}
                </Button>
              )}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={mappingField !== null} onOpenChange={(open) => !open && setMappingField(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {t("sidebarNav.labelFields.translationTitle")}
              {mappingField && (
                <span className="text-muted-foreground ml-2 text-sm font-normal">
                  {t(`sidebarNav.labelFields.${mappingField}`)}
                </span>
              )}
            </DialogTitle>
            <DialogDescription>{t("sidebarNav.labelFields.translationHint")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            {([0, 1] as const).map((slot) => {
              const code = pair[slot];
              const map = mappingField === "name" ? text : mappingField === "scope" ? scope : notes;
              const slotDefaults = leafDefaults(editedItem, catalog, code);
              const placeholder =
                mappingField === "name"
                  ? slotDefaults.name
                  : mappingField === "scope"
                    ? slotDefaults.scope
                    : slotDefaults.notes;
              const update = (value: string) => {
                if (mappingField === "name") setText((current) => ({ ...current, [code]: value }));
                else if (mappingField === "scope")
                  setScope((current) => ({ ...current, [code]: value }));
                else setNotes((current) => ({ ...current, [code]: value }));
              };
              return (
                <div key={slot} className="space-y-1.5">
                  <Select
                    value={code}
                    onValueChange={(value) => setPairLanguage(slot, normalizeLanguage(value))}
                  >
                    <SelectTrigger
                      size="sm"
                      className="w-full"
                      aria-label={t("settings.appearance.language")}
                    >
                      <SelectValue>{languageNativeName(code)}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {LANGUAGES.map((language) => (
                        <SelectItem key={language.code} value={language.code}>
                          {language.nativeName}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {mappingField === "notes" ? (
                    <Textarea
                      rows={3}
                      value={map[code] ?? ""}
                      onChange={(event) => update(event.target.value)}
                      placeholder={placeholder}
                      aria-label={languageNativeName(code)}
                    />
                  ) : (
                    <Input
                      value={map[code] ?? ""}
                      onChange={(event) => update(event.target.value)}
                      placeholder={placeholder}
                      aria-label={languageNativeName(code)}
                    />
                  )}
                </div>
              );
            })}
          </div>
          <DialogFooter>
            <Button type="button" onClick={() => setMappingField(null)}>
              {t("sidebarNav.labelFields.translationDone")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The language icon next to a name field; opens the configured pair's mapping. */
function LanguageButton({ current, onOpen }: { current: LanguageCode; onOpen: () => void }) {
  const { t } = useAppTranslation();
  const title = t("sidebarNav.labelFields.editTranslation");
  return (
    <button
      type="button"
      aria-label={`${title} (${languageNativeName(current)})`}
      title={title}
      onClick={(event) => {
        event.preventDefault();
        onOpen();
      }}
      className="text-muted-foreground hover:text-foreground focus-visible:outline-foreground inline-flex size-5 shrink-0 items-center justify-center rounded focus-visible:outline-2"
    >
      <Languages className="size-3.5" />
    </button>
  );
}

function draftTitle(draft: Draft | null, t: (key: string) => string): string {
  if (!draft) return "";
  switch (draft.mode) {
    case "newGroup":
      return t("sidebarManager.addGroup");
    case "renameGroup":
      return t("sidebarManager.renameGroup");
    case "deleteGroup":
      return t("sidebarManager.deleteGroup");
    case "newParent":
      return t("sidebarManager.addParent");
    case "editItem":
      return t("sidebarManager.editTitle");
  }
}

function findParent(config: SidebarConfig, id: string) {
  for (const group of config.groups) {
    const parent = group.items.find((item) => item.kind === "parent" && item.id === id);
    if (parent && parent.kind === "parent") return parent;
  }
  return null;
}

/** An entry anywhere in the layout, a parent's children included. */
function findItem(config: SidebarConfig, id: string): SidebarItem | null {
  for (const group of config.groups) {
    for (const item of group.items) {
      if (item.id === id) return item;
      if (item.kind !== "parent") continue;
      const child = item.children.find((entry) => entry.id === id);
      if (child) return child;
    }
  }
  return null;
}

/** The entry an id stands for, when it is not in the layout yet. */
function leafFor(
  itemId: string,
  unplacedRoutes: AppRoute[],
  tabPlugins: PluginView[],
  unplacedLinks: Link[]
): SidebarLeafItem | null {
  const [kind, ...rest] = itemId.split(":");
  const ref = rest.join(":");

  if (kind === "route" && unplacedRoutes.some((route) => route.id === ref)) {
    return { kind: "route", id: itemId, route: ref };
  }
  if (kind === "plugin" && tabPlugins.some((plugin) => plugin.id === ref)) {
    return { kind: "plugin", id: itemId, plugin: ref };
  }
  if (kind === "link" && unplacedLinks.some((link) => link.id === ref)) {
    return { kind: "link", id: itemId, link: ref };
  }
  return null;
}

/** One group: draggable as a whole, and a drop target for its own entries. */
function GroupCard({
  group,
  catalog,
  onRename,
  onDelete,
  onAddParent,
  onEdit,
  onRemoveParent,
  onDefaultChild,
}: {
  group: SidebarConfig["groups"][number];
  catalog: Catalog;
  onRename: () => void;
  onDelete: () => void;
  onAddParent: () => void;
  onEdit: (id: string) => void;
  onRemoveParent: (id: string) => void;
  onDefaultChild: (parentId: string, childId: string) => void;
}) {
  const { t, language } = useAppTranslation();
  const { setNodeRef, transform, transition, attributes, listeners, isDragging } = useSortable({
    id: sortGroupId(group.id),
  });
  const { setNodeRef: setHeadRef } = useDroppable({ id: boxId(headBox(group.id)) });
  const { preview } = useContext(DragStateContext);

  const box = groupBox(group.id);
  const isHeadTarget = preview?.box === headBox(group.id);
  const isBoxTarget = preview?.box === box;
  const isReorderTarget = preview?.groupId === group.id;
  // The title row always draws the line, even for an entry already in the
  // group: the sortable gap only ever opens where that entry is now.
  const showLine = Boolean(isHeadTarget || (isBoxTarget && preview?.from !== box));

  return (
    <div
      ref={setNodeRef}
      data-sortable=""
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
      className={cn(
        "bg-card rounded-lg border motion-reduce:transition-none!",
        isDragging && "opacity-60",
        isReorderTarget && "outline-primary outline-1 outline-dashed"
      )}
    >
      <div
        ref={setHeadRef}
        className={cn(
          "border-border flex items-center gap-1 border-b px-2 py-1.5",
          isHeadTarget && "bg-primary/5 outline-primary outline-1 outline-dashed"
        )}
      >
        <button
          id={sortGroupId(group.id)}
          type="button"
          className="text-muted-foreground hover:text-foreground focus-visible:outline-foreground inline-flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded focus-visible:outline-2 active:cursor-grabbing"
          aria-label={t("shell.action", {
            action: t("sidebarManager.dragGroup"),
            name: localizedText(group.name, language) ?? group.id,
          })}
          title={t("shell.action", {
            action: t("sidebarManager.dragGroup"),
            name: localizedText(group.name, language) ?? group.id,
          })}
          {...attributes}
          {...listeners}
        >
          <GripVertical className="size-3.5" />
        </button>
        <span
          title={localizedText(group.name, language) ?? group.id}
          className="truncate text-sm font-medium"
        >
          {localizedText(group.name, language) ?? group.id}
        </span>
        <span className="bg-secondary text-secondary-foreground rounded-full px-1.5 text-xs">
          {group.items.length}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t("shell.action", {
              action: t("sidebarManager.renameGroup"),
              name: localizedText(group.name, language) ?? group.id,
            })}
            title={t("shell.action", {
              action: t("sidebarManager.renameGroup"),
              name: localizedText(group.name, language) ?? group.id,
            })}
            onClick={() => onRename()}
          >
            <Pencil />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t("shell.action", {
              action: t("sidebarManager.deleteGroup"),
              name: localizedText(group.name, language) ?? group.id,
            })}
            title={t("shell.action", {
              action: t("sidebarManager.deleteGroup"),
              name: localizedText(group.name, language) ?? group.id,
            })}
            onClick={onDelete}
          >
            <Trash2 />
          </Button>
        </div>
      </div>

      <SortableContext
        items={group.items.map((item) => sortItemId(item.id))}
        strategy={verticalListSortingStrategy}
      >
        <div
          className={cn(
            "min-h-10 space-y-1 p-1.5",
            isBoxTarget && "bg-primary/5 outline-primary outline-1 outline-dashed"
          )}
        >
          {group.items.length === 0 && (
            <p className="text-muted-foreground px-1 py-1 text-xs">
              {t("sidebarManager.emptyGroup")}
            </p>
          )}
          {group.items.map((item, index) => (
            <Fragment key={item.id}>
              <DropLine visible={showLine && preview?.insertAt === index} />
              {item.kind === "parent" ? (
                <ParentCard
                  parent={item}
                  catalog={catalog}
                  onEdit={onEdit}
                  onDelete={() => onRemoveParent(item.id)}
                  onDefaultChild={(childId) => onDefaultChild(item.id, childId)}
                />
              ) : (
                <ItemRow item={item} catalog={catalog} onEdit={() => onEdit(item.id)} />
              )}
            </Fragment>
          ))}
          <DropLine visible={showLine && (preview?.insertAt ?? 0) >= group.items.length} />
        </div>
      </SortableContext>

      <div className="border-border border-t px-2 py-1">
        <Button type="button" variant="ghost" size="sm" onClick={onAddParent}>
          <Plus className="size-3.5" />
          {t("sidebarManager.addParent")}
        </Button>
      </div>
    </div>
  );
}

/** A first-level entry that holds the second level. */
function ParentCard({
  parent,
  catalog,
  onEdit,
  onDelete,
  onDefaultChild,
}: {
  parent: Extract<SidebarItem, { kind: "parent" }>;
  catalog: Catalog;
  onEdit: (id: string) => void;
  onDelete: () => void;
  onDefaultChild: (childId: string) => void;
}) {
  const { t, language } = useAppTranslation();
  const { setNodeRef, transform, transition, attributes, listeners, isDragging } = useSortable({
    id: sortItemId(parent.id),
  });
  const { setNodeRef: setDropRef } = useDroppable({ id: boxId(parentBox(parent.id)) });
  const { kind, preview } = useContext(DragStateContext);
  const parentId = useId();
  const Icon = iconOf(parent, catalog);

  const box = parentBox(parent.id);
  const isTarget = preview?.box === box;
  // A parent cannot become a second-level entry, so every parent's inside is
  // marked as refusing one while a parent is what is being dragged.
  const refusesParents = kind === "parent";
  const showLine = isTarget && !preview?.invalid && preview?.from !== box;

  return (
    <div
      ref={setNodeRef}
      data-sortable=""
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
      className={cn(
        "bg-background rounded-md border motion-reduce:transition-none!",
        isDragging && "opacity-60"
      )}
    >
      <div className="flex items-center gap-1 px-2 py-1.5">
        <button
          id={sortItemId(parent.id)}
          type="button"
          className="text-muted-foreground hover:text-foreground focus-visible:outline-foreground inline-flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded focus-visible:outline-2 active:cursor-grabbing"
          aria-label={t("shell.action", {
            action: t("sidebarManager.dragParent"),
            name: localizedText(parent.name, language) ?? parent.id,
          })}
          title={t("shell.action", {
            action: t("sidebarManager.dragParent"),
            name: localizedText(parent.name, language) ?? parent.id,
          })}
          {...attributes}
          {...listeners}
        >
          <GripVertical className="size-3.5" />
        </button>
        {createElement(Icon, {
          className: "text-muted-foreground size-3.5 shrink-0",
          style: parent.iconColor ? { color: parent.iconColor } : undefined,
        })}
        <span
          id={parentId}
          title={localizedText(parent.name, language) ?? parent.id}
          className="truncate text-sm font-medium"
        >
          {localizedText(parent.name, language) ?? parent.id}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t("shell.action", {
              action: t("sidebarManager.edit"),
              name: localizedText(parent.name, language) ?? parent.id,
            })}
            title={t("shell.action", {
              action: t("sidebarManager.edit"),
              name: localizedText(parent.name, language) ?? parent.id,
            })}
            onClick={() => onEdit(parent.id)}
          >
            <Pencil />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t("shell.action", {
              action: t("sidebarManager.deleteParent"),
              name: localizedText(parent.name, language) ?? parent.id,
            })}
            title={t("shell.action", {
              action: t("sidebarManager.deleteParent"),
              name: localizedText(parent.name, language) ?? parent.id,
            })}
            onClick={onDelete}
          >
            <GitFork />
          </Button>
        </div>
      </div>

      <div
        ref={setDropRef}
        className={cn(
          "border-border min-h-10 border-t p-1.5",
          refusesParents
            ? isTarget
              ? "bg-destructive/5 outline-destructive outline-1 outline-dashed"
              : "outline-destructive/40 outline-1 outline-dashed"
            : isTarget && "bg-primary/5 outline-primary outline-1 outline-dashed"
        )}
      >
        <SortableContext
          items={parent.children.map((child) => sortItemId(child.id))}
          strategy={verticalListSortingStrategy}
        >
          <RadioGroup
            aria-labelledby={parentId}
            value={parent.defaultChild ?? ""}
            onValueChange={onDefaultChild}
            className="gap-1"
          >
            {parent.children.length === 0 && (
              <p className="text-muted-foreground px-1 py-1 text-xs">
                {t("sidebarManager.emptyParent")}
              </p>
            )}
            {parent.children.map((child, index) => (
              <Fragment key={child.id}>
                <DropLine visible={showLine && preview?.insertAt === index} />
                <ChildRow
                  selected={parent.defaultChild === child.id}
                  child={child}
                  catalog={catalog}
                  onEdit={() => onEdit(child.id)}
                />
              </Fragment>
            ))}
            <DropLine visible={showLine && (preview?.insertAt ?? 0) >= parent.children.length} />
          </RadioGroup>
        </SortableContext>
      </div>
    </div>
  );
}

/** A second-level entry: draggable, and selectable as the parent's default. */
function ChildRow({
  selected,
  child,
  catalog,
  onEdit,
}: {
  selected: boolean;
  child: SidebarLeafItem;
  catalog: Catalog;
  onEdit: () => void;
}) {
  const { t, language } = useAppTranslation();
  const radioId = useId();
  const { setNodeRef, transform, transition, attributes, listeners, isDragging } = useSortable({
    id: sortItemId(child.id),
  });
  const Icon = iconOf(child, catalog);

  return (
    <div
      ref={setNodeRef}
      data-sortable=""
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
      className={cn(
        "bg-card flex items-center gap-2 rounded-md border px-2 py-1 motion-reduce:transition-none!",
        isDragging && "opacity-60"
      )}
    >
      <button
        id={sortItemId(child.id)}
        type="button"
        className="text-muted-foreground hover:text-foreground focus-visible:outline-foreground inline-flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded focus-visible:outline-2 active:cursor-grabbing"
        aria-label={t("shell.action", {
          action: t("sidebarManager.dragEntry"),
          name: labelOf(child, catalog, language),
        })}
        title={t("shell.action", {
          action: t("sidebarManager.dragEntry"),
          name: labelOf(child, catalog, language),
        })}
        {...attributes}
        {...listeners}
      >
        <GripVertical className="size-3.5" />
      </button>
      {createElement(Icon, {
        className: "text-muted-foreground size-3.5 shrink-0",
        style: child.iconColor ? { color: child.iconColor } : undefined,
      })}
      <span
        id={`${radioId}-name`}
        title={labelOf(child, catalog, language)}
        className={cn("truncate text-sm", selected && "font-medium")}
      >
        {labelOf(child, catalog, language)}
      </span>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <RadioGroupItem
          aria-labelledby={`${radioId}-name ${radioId}-label`}
          value={child.id}
          id={radioId}
          title={t("sidebarManager.defaultHint")}
        />
        <Label
          id={`${radioId}-label`}
          htmlFor={radioId}
          className="text-muted-foreground text-xs font-normal"
        >
          {t("sidebarManager.defaultChild")}
        </Label>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t("shell.action", {
            action: t("sidebarManager.edit"),
            name: labelOf(child, catalog, language),
          })}
          title={t("shell.action", {
            action: t("sidebarManager.edit"),
            name: labelOf(child, catalog, language),
          })}
          onClick={onEdit}
        >
          <Pencil />
        </Button>
      </div>
    </div>
  );
}

/** A first-level entry that is a page of its own. */
function ItemRow({
  item,
  catalog,
  onEdit,
}: {
  item: SidebarLeafItem;
  catalog: Catalog;
  onEdit: () => void;
}) {
  const { t, language } = useAppTranslation();
  const { setNodeRef, transform, transition, attributes, listeners, isDragging } = useSortable({
    id: sortItemId(item.id),
  });
  const Icon = iconOf(item, catalog);

  return (
    <div
      ref={setNodeRef}
      data-sortable=""
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
      className={cn(
        "bg-background flex items-center gap-2 rounded-md border px-2 py-1.5 motion-reduce:transition-none!",
        isDragging && "opacity-60"
      )}
    >
      <button
        id={sortItemId(item.id)}
        type="button"
        className="text-muted-foreground hover:text-foreground focus-visible:outline-foreground inline-flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded focus-visible:outline-2 active:cursor-grabbing"
        aria-label={t("shell.action", {
          action: t("sidebarManager.dragEntry"),
          name: labelOf(item, catalog, language),
        })}
        title={t("shell.action", {
          action: t("sidebarManager.dragEntry"),
          name: labelOf(item, catalog, language),
        })}
        {...attributes}
        {...listeners}
      >
        <GripVertical className="size-3.5" />
      </button>
      {createElement(Icon, {
        className: "text-muted-foreground size-3.5 shrink-0",
        style: item.iconColor ? { color: item.iconColor } : undefined,
      })}
      <span title={labelOf(item, catalog, language)} className="truncate text-sm">
        {labelOf(item, catalog, language)}
      </span>
      <div className="ml-auto flex shrink-0 items-center">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t("shell.action", {
            action: t("sidebarManager.edit"),
            name: labelOf(item, catalog, language),
          })}
          title={t("shell.action", {
            action: t("sidebarManager.edit"),
            name: labelOf(item, catalog, language),
          })}
          onClick={onEdit}
        >
          <Pencil />
        </Button>
      </div>
    </div>
  );
}

/** A row that is not in the layout: drag it into a group to place it. */
function DraggableRow({
  id,
  label,
  icon: Icon,
}: {
  id: string;
  label: string;
  icon: AppRouteIcon;
}) {
  const { setNodeRef, transform, attributes, listeners, isDragging } = useDraggable({ id });

  return (
    <div
      ref={setNodeRef}
      id={id}
      title={label}
      style={{ transform: CSS.Translate.toString(transform) }}
      className={cn(
        "bg-background flex items-center gap-2 rounded-md border border-dashed px-2 py-1.5",
        isDragging && "opacity-60"
      )}
      {...attributes}
      {...listeners}
    >
      <GripVertical className="text-muted-foreground size-3.5 shrink-0" />
      <Icon className="text-muted-foreground size-3.5 shrink-0" />
      <span className="truncate text-sm">{label}</span>
    </div>
  );
}

/**
 * One of the two lists outside the layout.
 *
 * Dropping an entry here removes it from the layout: a page falls back into
 * 其他, a plugin goes back to the plugins page's tabs.
 */
function OutsideCard({
  box,
  title,
  hint,
  empty,
  children,
}: {
  box: string;
  title: string;
  hint: string;
  empty: string;
  children: ReactNode;
}) {
  const { setNodeRef } = useDroppable({ id: boxId(box) });
  const { preview } = useContext(DragStateContext);
  const isTarget = preview?.box === box;
  const hasChildren = Array.isArray(children) ? children.length > 0 : Boolean(children);

  return (
    <div
      ref={setNodeRef}
      className={cn(
        "bg-card rounded-lg border border-dashed",
        isTarget && "bg-primary/5 outline-primary outline-1 outline-dashed"
      )}
    >
      <div className="border-border flex items-center gap-2 border-b border-dashed px-3 py-1.5">
        <span className="text-muted-foreground text-sm font-medium">{title}</span>
        <span className="text-muted-foreground ml-auto text-xs">{hint}</span>
      </div>
      <div className="min-h-10 space-y-1 p-1.5">
        {hasChildren ? (
          children
        ) : (
          <p className="text-muted-foreground px-1 py-1 text-xs">{empty}</p>
        )}
        <DropLine visible={isTarget} />
      </div>
    </div>
  );
}

/** The marker showing where the dragged entry would land. */
function DropLine({ visible }: { visible: boolean }) {
  if (!visible) return null;

  return <div aria-hidden className="border-primary mx-1 border-t-2 border-dashed" />;
}
