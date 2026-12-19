import { Globe, Package } from "lucide-react";
import {
  type AppRoute,
  type AppRouteGroup,
  type AppRouteIcon,
  type AppRouteId,
  enSidebarNav,
  zhSidebarNav,
  sidebarNavLocale,
} from "@/lib/app-routes";
import { resolveIcon } from "@/lib/icon-set";
import type {
  Link,
  PluginView,
  SidebarConfig,
  SidebarGroup,
  SidebarItem,
  SidebarLeafItem,
  SidebarLocalizedText,
  SidebarPluginItem,
  SidebarRouteItem,
  SidebarText,
} from "@/commands";

/** Group ids the sidebar starts with, before anything is rearranged. */
const DEFAULT_GROUP_IDS: AppRouteGroup[] = ["workspace", "ecosystem", "agents", "plugins"];

/** Group labels the sidebar starts with, keyed by the same ids. */
export const DEFAULT_GROUP_NAMES: Record<AppRouteGroup, string> = {
  workspace: zhSidebarNav.groupWorkspace,
  ecosystem: zhSidebarNav.groupEcosystem,
  agents: zhSidebarNav.groupAgents,
  plugins: zhSidebarNav.groupPlugins,
  // The servers group exists only so `AppRoute.group` stays exhaustive: it is
  // deliberately absent from DEFAULT_GROUP_IDS, so the entry lands in 「其他」.
  servers: zhSidebarNav.groupServers,
  // Same deal as `servers`: named here for type completeness, kept out of
  // DEFAULT_GROUP_IDS so the FRP console lands in 「其他」.
  frp: zhSidebarNav.groupFrp,
  // Same deal again: the Markdown editor is listed in 「其他」.
  mdEditor: zhSidebarNav.groupMdEditor,
  // Same deal again: the task manager is listed in 「其他」.
  taskManager: zhSidebarNav.groupTaskManager,
  // Same deal again: the mail page is listed in 「其他」.
  oneMail: zhSidebarNav.groupOneMail,
  moin: zhSidebarNav.groupMoin,
  // Same deal again: the environment page is listed in 「其他」.
  mise: zhSidebarNav.groupMise,
  // Same deal again: the Codeg page is listed in 「其他」.
  codeg: zhSidebarNav.groupCodeg,
};

/** Id of the computed 「其他」 group; never written to the layout file. */
export const OTHER_GROUP_ID = "__other__";

/**
 * Picks one language's custom text, falling back to the other language and then
 * to the legacy single string. Blank values are treated as unset so a user can
 * switch back to the built-in wording by clearing both fields.
 */
export function localizedText(
  value: SidebarLocalizedText | SidebarText | null | undefined,
  language: string | undefined
): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (!value || typeof value !== "object") return null;
  const lang = sidebarNavLocale(language);
  const primary = value[lang]?.trim();
  if (primary) return primary;
  const other = value[lang === "zh" ? "en" : "zh"]?.trim();
  return other || null;
}

/** Custom text wins; built-in defaults are translated for the active language. */
function displayName(
  custom: SidebarText | undefined,
  fallback: string,
  language: string | undefined
): string {
  const own = localizedText(custom, language);
  if (own) return own;
  const defaultGroup = DEFAULT_GROUP_IDS.find((id) => DEFAULT_GROUP_NAMES[id] === fallback);
  if (!defaultGroup) return fallback;
  const nav = sidebarNavLocale(language) === "zh" ? zhSidebarNav : enSidebarNav;
  const key = `group${defaultGroup[0].toUpperCase()}${defaultGroup.slice(1)}` as keyof typeof nav;
  return String(nav[key]);
}

type NavText = {
  navLabel: string;
  title: string;
  scope: string;
  description: string;
  items: string[];
};

const navFor = (language: "zh" | "en") =>
  (language === "zh" ? zhSidebarNav : enSidebarNav).routes as Record<string, NavText>;

/**
 * A blank field keeps the built-in wording. Mirrors `localizedText`: a value
 * in one language is the answer for both when the other is empty.
 */
const oneText = (value: SidebarText | undefined, language: "zh" | "en") => {
  const primary = value?.[language]?.trim();
  if (primary) return primary;
  const other = value?.[language === "zh" ? "en" : "zh"]?.trim();
  return other || null;
};

/**
 * Fills in the built-in labels for both languages in a saved layout, including
 * second-level entries, so sidebar.json carries every mapping the manager
 * shows. A custom override always wins; a blank field is left blank, which
 * keeps the built-in wording live in the sidebar.
 */
export function ensureLocalizedDefaults(config: SidebarConfig): SidebarConfig {
  const nav = { zh: navFor("zh"), en: navFor("en") };

  const seedLeaf = (leaf: SidebarLeafItem) => {
    if (leaf.kind !== "route") return;
    const built = nav.zh[leaf.route];
    if (!built) return;
    const current = leaf.labelI18n;
    if (oneText(current, "zh") || oneText(current, "en")) return;
    leaf.labelI18n = { zh: built.navLabel, en: nav.en[leaf.route]?.navLabel ?? built.navLabel };
    const scope = leaf.scopeI18n;
    if (!oneText(scope, "zh") && !oneText(scope, "en"))
      leaf.scopeI18n = { zh: built.scope, en: nav.en[leaf.route]?.scope ?? built.scope };
    const notes = leaf.notesI18n;
    if (!oneText(notes, "zh") && !oneText(notes, "en"))
      leaf.notesI18n = {
        zh: built.description,
        en: nav.en[leaf.route]?.description ?? built.description,
      };
  };

  for (const group of config.groups) {
    if (!group.nameI18n?.zh?.trim() && !group.nameI18n?.en?.trim()) {
      const id = DEFAULT_GROUP_IDS.find((group_id) => DEFAULT_GROUP_NAMES[group_id] === group.name);
      if (id) {
        const key = `group${id[0].toUpperCase()}${id.slice(1)}` as keyof typeof zhSidebarNav;
        group.nameI18n = {
          zh: String(zhSidebarNav[key]),
          en: String(enSidebarNav[key]),
        };
      }
    }
    for (const item of group.items) {
      if (item.kind === "parent") item.children.forEach(seedLeaf);
      else seedLeaf(item);
    }
  }
  return config;
}

/** Ids are stable per target, so writing the layout twice yields the same file. */
export const routeItemId = (route: string) => `route:${route}`;
export const pluginItemId = (plugin: string) => `plugin:${plugin}`;

/**
 * The path a plugin's own page is drawn at, with the plugin in `?id=`. It has no
 * entry in the route table, so the sidebar builds the URL itself.
 */
export const PLUGIN_FOCUS_PATH = "/plugin-focus";

/** The subtitle a plugin's page falls back to: its name and version. */
export const pluginTagline = (plugin: PluginView) =>
  plugin.version ? `${plugin.name} ${plugin.version}` : plugin.name;

/** A plugin earns a sidebar entry only when it can actually show a page. */
export function sidebarReady(plugin: PluginView): boolean {
  return plugin.error === null && plugin.enabled && (plugin.ui?.length ?? 0) > 0;
}

/**
 * The layout a fresh install starts with: every built-in page in its route
 * group.
 *
 * Plugins start out under the plugins page's tabs. The manager is where a
 * plugin is dragged into the sidebar, so a new install has nothing to guess.
 */
export function buildDefaultConfig(routes: AppRoute[]): SidebarConfig {
  const groups: SidebarGroup[] = DEFAULT_GROUP_IDS.map((group) => ({
    id: `group:${group}`,
    name: DEFAULT_GROUP_NAMES[group],
    items: routes
      .filter((route) => route.group === group)
      .map((route): SidebarLeafItem => ({
        kind: "route",
        id: routeItemId(route.id),
        route: route.id,
      })),
  }));

  return ensureLocalizedDefaults({ version: 1, groups });
}

/** Names the built-in groups in the requested language, without saving them. */
/** One entry the sidebar can draw, with everything it needs already resolved. */
export type ResolvedLeaf = {
  kind: "route" | "plugin" | "link";
  /** Entry id from the layout file. */
  id: string;
  /** Route id, plugin id, or a bookmark's id. */
  ref: string;
  label: string;
  icon: AppRouteIcon;
  /** The entry's chosen colour, or `null` for the theme's own. */
  iconColor: string | null;
  href: string;
  /** Only for `kind === "link"`: the bookmark's URL. */
  url?: string;
};

export type ResolvedParent = {
  kind: "parent";
  id: string;
  name: string;
  /** The parent's own icon, or its default child's when it has none of its own. */
  icon: AppRouteIcon | null;
  /** The parent's chosen colour, or `null` for the theme's own. */
  iconColor: string | null;
  /** Resolved id of the child a click opens; `null` when there are none. */
  defaultChildId: string | null;
  children: ResolvedLeaf[];
};

export type ResolvedItem = ResolvedLeaf | ResolvedParent;

export type ResolvedGroup = {
  id: string;
  name: string;
  items: ResolvedItem[];
};

/** Route ids and plugin ids the layout refers to, wherever they sit. */
export function placedIds(config: SidebarConfig): {
  routes: Set<string>;
  plugins: Set<string>;
} {
  const routes = new Set<string>();
  const plugins = new Set<string>();

  const visit = (item: SidebarItem) => {
    if (item.kind === "route") routes.add(item.route);
    else if (item.kind === "plugin") plugins.add(item.plugin);
    else if (item.kind === "parent") item.children.forEach(visit);
  };

  config.groups.forEach((group) => group.items.forEach(visit));
  return { routes, plugins };
}

/**
 * Bookmark ids the layout places, wherever they sit.
 *
 * The sidebar manager uses this to tell which bookmarks are still available to
 * drag in — the same question {@link placedIds} answers for routes and plugins.
 */
export function placedLinkIds(config: SidebarConfig): Set<string> {
  const ids = new Set<string>();
  for (const leaf of placedLeaves(config)) {
    if (leaf.kind === "link") ids.add(leaf.link);
  }
  return ids;
}

/**
 * The layout entry for a built-in page, which is where that page's custom name,
 * icon, subtitle, and note are kept. `null` while the page sits in 其他, or
 * before the layout has loaded.
 */
export function routeOverride(
  config: SidebarConfig | null,
  routeId: string,
  language?: string,
  defaults?: { scope?: string; notes?: string }
): {
  label: string | null;
  scope: string | null;
  notes: string | null;
  item: SidebarRouteItem;
} | null {
  if (!config) return null;

  for (const leaf of placedLeaves(config)) {
    if (leaf.kind === "route" && leaf.route === routeId) {
      return {
        label: localizedText(leaf.labelI18n ?? leaf.label, language),
        scope: localizedText(leaf.scopeI18n ?? leaf.scope, language) ?? defaults?.scope ?? null,
        notes: localizedText(leaf.notesI18n ?? leaf.notes, language) ?? defaults?.notes ?? null,
        item: leaf,
      };
    }
  }
  return null;
}

/** The layout entry for a plugin's page, holding the same overrides. */
export function pluginOverride(
  config: SidebarConfig | null,
  pluginId: string,
  language?: string,
  defaults?: { scope?: string; notes?: string }
): {
  label: string | null;
  scope: string | null;
  notes: string | null;
  item: SidebarPluginItem;
} | null {
  if (!config) return null;

  for (const leaf of placedLeaves(config)) {
    if (leaf.kind === "plugin" && leaf.plugin === pluginId) {
      return {
        label: localizedText(leaf.labelI18n ?? leaf.label, language),
        scope: localizedText(leaf.scopeI18n ?? leaf.scope, language) ?? defaults?.scope ?? null,
        notes: localizedText(leaf.notesI18n ?? leaf.notes, language) ?? defaults?.notes ?? null,
        item: leaf,
      };
    }
  }
  return null;
}

/** Every leaf the layout places, parents flattened, in sidebar order. */
function* placedLeaves(config: SidebarConfig): Generator<SidebarLeafItem> {
  for (const group of config.groups) {
    for (const item of group.items) {
      if (item.kind === "parent") yield* item.children;
      else yield item;
    }
  }
}

/**
 * Turns the layout into what the sidebar draws.
 *
 * Entries whose target no longer exists are dropped rather than rendered as a
 * dead row — a route removed in code, an uninstalled plugin, or one that is
 * disabled right now. The layout keeps them, so re-enabling brings them back.
 * The left-over built-in pages are collected into a trailing 其他 group.
 *
 * `customIcons` maps a file stem to the SVG component the icons folder holds;
 * without it (before the folder has been read) a `custom:` entry falls back to
 * its page's own icon.
 */
export function resolveSidebar(
  config: SidebarConfig,
  routes: AppRoute[],
  plugins: PluginView[],
  customIcons?: Map<string, AppRouteIcon>,
  /** Bookmark bodies; with none, every link entry is dangling and skipped. */
  links: Link[] = [],
  language?: string
): ResolvedGroup[] {
  const routeById = new Map(routes.map((route) => [route.id, route]));
  const pluginById = new Map(plugins.map((plugin) => [plugin.id, plugin]));
  const linkById = new Map(links.map((link) => [link.id, link]));

  const leafOf = (item: SidebarLeafItem): ResolvedLeaf | null => {
    if (item.kind === "route") {
      const route = routeById.get(item.route as AppRouteId);
      if (!route) return null;
      return {
        kind: "route",
        id: item.id,
        ref: route.id,
        label: localizedText(item.labelI18n ?? item.label, language) ?? route.navLabel,
        icon: resolveIcon(item.icon, customIcons) ?? route.icon,
        iconColor: item.iconColor ?? null,
        href: route.path,
      };
    }

    if (item.kind === "link") {
      // A bookmark's URL and label live in `links.json`. A missing entry is
      // dangling: the row is skipped, and the layout keeps the reference so the
      // bookmark reappears if it is added back under the same id.
      const link = linkById.get(item.link);
      if (!link) return null;
      return {
        kind: "link",
        id: item.id,
        ref: link.id,
        label: localizedText(item.labelI18n ?? item.label, language) ?? (link.label || link.url),
        icon: resolveIcon(item.icon, customIcons) ?? Globe,
        iconColor: item.iconColor ?? null,
        href: "/browser",
        url: link.url,
      };
    }

    const plugin = pluginById.get(item.plugin);
    if (!plugin || !sidebarReady(plugin)) return null;
    return {
      kind: "plugin",
      id: item.id,
      ref: plugin.id,
      label: localizedText(item.labelI18n ?? item.label, language) ?? plugin.name,
      icon: resolveIcon(item.icon, customIcons) ?? Package,
      iconColor: item.iconColor ?? null,
      href: `${PLUGIN_FOCUS_PATH}?id=${encodeURIComponent(plugin.id)}`,
    };
  };

  const resolveItem = (item: SidebarItem): ResolvedItem | null => {
    if (item.kind !== "parent") return leafOf(item);

    const children = item.children
      .map(leafOf)
      .filter((child): child is ResolvedLeaf => child !== null);
    if (children.length === 0) return null;

    // A dangling default would leave the parent with nothing to open; the first
    // child is always a safe answer.
    const wanted = item.defaultChild;
    const defaultChild = children.find((child) => child.id === wanted) ?? children[0];

    return {
      kind: "parent",
      id: item.id,
      name: localizedText(item.nameI18n, language) ?? item.name,
      icon: resolveIcon(item.icon, customIcons) ?? defaultChild.icon,
      iconColor: item.iconColor ?? null,
      defaultChildId: defaultChild.id,
      children,
    };
  };

  const groups: ResolvedGroup[] = config.groups
    .map((group) => ({
      id: group.id,
      name: displayName(group.nameI18n, group.name, language),
      items: group.items.map(resolveItem).filter((item): item is ResolvedItem => item !== null),
    }))
    .filter((group) => group.items.length > 0);

  const placed = placedIds(config);
  const other: ResolvedLeaf[] = [];
  for (const route of routes) {
    if (placed.routes.has(route.id)) continue;
    other.push({
      kind: "route",
      id: routeItemId(route.id),
      ref: route.id,
      label: route.navLabel,
      icon: route.icon,
      iconColor: null,
      href: route.path,
    });
  }
  if (other.length > 0) {
    groups.push({
      id: OTHER_GROUP_ID,
      name: sidebarNavLocale(language) === "zh" ? zhSidebarNav.groupOther : enSidebarNav.groupOther,
      items: other,
    });
  }

  return groups;
}
