/**
 * The main window's sidebar layout.
 *
 * Groups hold first-level entries; an entry is either a page of its own or a
 * parent whose children are the second level. A parent has no target — a click
 * opens its `defaultChild`. Order is the array order; nothing carries a sort
 * index.
 *
 * Every user-written text is a map keyed by language code (see
 * `@/i18n/languages`), e.g. `{ "zh-CN": "项目", "en": "Projects" }`.
 */
export interface SidebarConfig {
  /** Schema version, so a later shape change can migrate instead of guess. */
  version: number;
  /**
   * Keep each page mounted after the user moves on, so coming back finds it as
   * they left it. Absent means off.
   */
  cachePages?: boolean;
  /**
   * The two languages the sidebar manager's translation dialog shows, in order.
   * Absent means the built-in default pair (Simplified Chinese and English).
   */
  languagePair?: [string, string];
  groups: SidebarGroup[];
}

/** A text stored per language; missing languages fall back to English. */
export type SidebarText = Record<string, string>;

export interface SidebarGroup {
  id: string;
  /** Custom group name in each language. */
  name: SidebarText;
  items: SidebarItem[];
}

/** A built-in page, referenced by route id rather than by path. */
export interface SidebarRouteItem {
  kind: "route";
  id: string;
  /** An `AppRouteId`. */
  route: string;
  /** Custom name per language; the page's own name is used when unset. */
  label?: SidebarText | null;
  /** Icon name from the picker's catalog; the page's own icon is used when unset. */
  icon?: string | null;
  /** CSS colour for the icon; the theme's own colour is used when unset. */
  iconColor?: string | null;
  /** Custom subtitle for the page header, per language. */
  scope?: SidebarText | null;
  /** Custom text for the header's question mark, per language. */
  notes?: SidebarText | null;
}

/** A plugin's page, referenced by the plugin's id. */
export interface SidebarPluginItem {
  kind: "plugin";
  id: string;
  plugin: string;
  /** Custom name per language; the plugin's own name is used when unset. */
  label?: SidebarText | null;
  /** Icon name from the picker's catalog; the plugin is drawn with a package when unset. */
  icon?: string | null;
  /** CSS colour for the icon; the theme's own colour is used when unset. */
  iconColor?: string | null;
  /** Custom subtitle for the page header, per language. */
  scope?: SidebarText | null;
  /** Custom text for the header's question mark, per language. */
  notes?: SidebarText | null;
}

/**
 * A bookmark's sidebar entry, referenced by its id in `links.json`.
 *
 * The layout only stores the reference: the URL and the label live in the
 * bookmark file, so deleting a bookmark leaves the entry dangling (and skipped)
 * instead of rewriting `sidebar.json`.
 */
export interface SidebarLinkItem {
  kind: "link";
  id: string;
  /** The bookmark id in `links.json`. */
  link: string;
  /** Custom name per language; the bookmark's own label is used when unset. */
  label?: SidebarText | null;
  /** Icon name from the picker's catalog; the bookmark is drawn with a globe when unset. */
  icon?: string | null;
  /** CSS colour for the icon; the theme's own colour is used when unset. */
  iconColor?: string | null;
}

/** A container that opens one of its children. */
export interface SidebarParentItem {
  kind: "parent";
  id: string;
  /** Custom parent name in each language. */
  name: SidebarText;
  /** Custom icon; the default child's icon is used when unset. */
  icon?: string | null;
  /** CSS colour for the icon; the theme's own colour is used when unset. */
  iconColor?: string | null;
  /** Id of the child a click on the parent opens; `null` falls back to the first. */
  defaultChild: string | null;
  /** Second-level entries. A parent may not hold another parent. */
  children: SidebarLeafItem[];
}

export type SidebarLeafItem = SidebarRouteItem | SidebarPluginItem | SidebarLinkItem;
export type SidebarItem = SidebarLeafItem | SidebarParentItem;

/** One SVG the picker offers, read from the icons folder. */
export interface SidebarCustomIcon {
  /** File stem; the layout stores it as `custom:<name>`. */
  name: string;
  /** The document text, which the frontend turns into a data URL. */
  svg: string;
}
