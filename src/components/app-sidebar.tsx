import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { ChevronRight, Package, UserRound } from "lucide-react";
import { CONFIG_CHANGED_EVENT, getConfig } from "@/commands";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { SidebarFeedback } from "@/components/sidebar-feedback";
import { Sheet, SheetContent, SheetTitle } from "@/components/overlays";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import logo from "@/assets/app-icons/wingharness-logo.svg";
import { cn } from "@/lib/utils";
import { appRoutes, localizeRoute } from "@/lib/app-routes";
import { useRouter } from "@/lib/router";
import { usePluginsStore } from "@/hooks/use-plugins-store";
import { useCustomIcons } from "@/hooks/use-custom-icons";
import { useSidebarStore } from "@/hooks/use-sidebar-store";
import { useBrowserLinks } from "@/hooks/use-browser-links";
import { requestBrowserOpen } from "@/lib/browser-open";
import {
  PLUGIN_FOCUS_PATH,
  resolveSidebar,
  type ResolvedLeaf,
  type ResolvedParent,
} from "@/lib/sidebar-config";

type AppSidebarProps = {
  activePath: string;
  fallbackLabel: string;
};

/** Only a plain left click is ours to intercept; leave modified clicks alone. */
function isPlainLeftClick(event: ReactMouseEvent<HTMLAnchorElement>) {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

export function AppSidebar({ activePath, fallbackLabel }: AppSidebarProps) {
  const { t, language } = useAppTranslation();
  const { isMobile, state, openMobile, setOpenMobile } = useSidebar();
  const compact = !isMobile && state === "collapsed";
  const { search } = useRouter();
  const activePluginId = new URLSearchParams(search).get("id");
  const { config } = useSidebarStore();
  const { plugins } = usePluginsStore();
  const { byName: customIcons } = useCustomIcons();
  const { links } = useBrowserLinks();

  // Routes resolve from the static table, plugins from the store, and bookmarks
  // from `links.json`, so an entry whose target is gone simply does not appear.
  const groups = useMemo(
    () =>
      config
        ? resolveSidebar(
            config,
            appRoutes.map((route) => localizeRoute(route, language)),
            plugins,
            customIcons,
            links,
            language
          )
        : [],
    [config, plugins, customIcons, links, language]
  );

  const isLeafActive = (leaf: ResolvedLeaf) => {
    // A bookmark is not a page of its own, so it is never highlighted.
    if (leaf.kind === "link") return false;
    if (leaf.kind === "route") return leaf.href === activePath;
    return activePath === PLUGIN_FOCUS_PATH && leaf.ref === activePluginId;
  };

  // The header names the entry the sidebar currently has selected, so it follows
  // both the route and the layout's custom labels.
  const activeLeaf =
    groups
      .flatMap((group) => group.items)
      .flatMap((item) => (item.kind === "parent" ? item.children : [item]))
      .find(isLeafActive) ?? null;
  const activeLabel = activeLeaf?.label ?? fallbackLabel;

  // Standalone is the default and hides the account; networked mode shows the
  // guest placeholder. The sidebar scrollbar is hidden unless the settings page
  // turns it on. Both live in `config.json`, so the footer and the scrollbar
  // follow the settings window's save through the event.
  const [networked, setNetworked] = useState(false);
  const [sidebarScrollbar, setSidebarScrollbar] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () => {
      getConfig()
        .then((next) => {
          if (!alive) return;
          setNetworked(next.config.networked);
          setSidebarScrollbar(next.config.sidebarScrollbar);
        })
        .catch((error: unknown) => {
          console.error("Failed to load the run mode and sidebar scrollbar:", error);
        });
    };
    load();
    const unlisten = listen(CONFIG_CHANGED_EVENT, load);
    return () => {
      alive = false;
      unlisten.then((fn) => fn());
    };
  }, []);

  const contents = (
    <>
      <SidebarHeader className={isMobile ? "pr-10" : undefined}>
        <div
          title={activeLabel}
          className={cn("flex items-center gap-2", compact ? "size-8" : "h-12 p-2")}
        >
          <img src={logo} alt="" className="size-8 shrink-0 rounded-lg" />
          <div className={cn("grid min-w-0 text-sm leading-tight", compact && "sr-only")}>
            <span className="truncate font-semibold">{t("app.title")}</span>
            <span className="truncate text-xs">{activeLabel}</span>
          </div>
        </div>
      </SidebarHeader>
      <SidebarContent
        className={cn(
          "group-data-[collapsible=icon]:overflow-y-auto",
          !sidebarScrollbar && "scrollbar-none"
        )}
      >
        <SidebarFeedback compact={compact} />
        {groups.map((group) => (
          <SidebarGroup key={group.id}>
            <SidebarGroupLabel>{group.name}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {group.items.map((item) =>
                  item.kind === "parent" ? (
                    <ParentEntry
                      key={item.id}
                      parent={item}
                      activeChildId={item.children.find((child) => isLeafActive(child))?.id ?? null}
                    />
                  ) : (
                    <LeafEntry key={item.id} leaf={item} active={isLeafActive(item)} sub={false} />
                  )
                )}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>

      {networked && (
        <SidebarFooter>
          <div title={t("shell.guest")} className="flex items-center gap-2 p-2 text-sm">
            <UserRound className="size-4 shrink-0" />
            <span className={compact ? "sr-only" : "truncate"}>{t("shell.guest")}</span>
          </div>
        </SidebarFooter>
      )}
    </>
  );

  if (isMobile) {
    return (
      <Sheet open={openMobile} onOpenChange={setOpenMobile}>
        <SheetContent
          side="left"
          data-sidebar="sidebar"
          data-slot="sidebar"
          data-mobile="true"
          aria-describedby={undefined}
          className="bg-sidebar text-sidebar-foreground w-72 max-w-full gap-0 p-0"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            document.getElementById("shell-sidebar-toggle")?.focus({ preventScroll: true });
          }}
        >
          <SheetTitle className="sr-only">{t("settings.appearance.sidebarManager")}</SheetTitle>
          {contents}
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Sidebar
      collapsible="icon"
      className="top-8 h-[calc(100svh-2rem)] overflow-hidden rounded-bl-lg"
    >
      {contents}
      <SidebarRail title={t("shell.toggle")} aria-label={t("shell.toggle")} />
    </Sidebar>
  );
}

/**
 * One page: a route's or a plugin's.
 *
 * A plugin's page draws a native webview owned by the window. Unless pages are
 * cached, leaving the page unmounts its `PluginBrowser`, whose cleanup releases
 * that webview, so an in-app navigation is enough — no document reload needed.
 */
function LeafEntry({
  leaf,
  active,
  sub,
  showTooltip = true,
  onActivate,
}: {
  leaf: ResolvedLeaf;
  active: boolean;
  sub: boolean;
  showTooltip?: boolean;
  onActivate?: () => void;
}) {
  const { navigate } = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const Icon = leaf.icon;
  const className = cn(active && "font-medium");

  const link = (
    <a
      href={leaf.href}
      aria-current={active ? "page" : undefined}
      title={leaf.label}
      onClick={(event) => {
        if (!isPlainLeftClick(event)) return;
        event.preventDefault();
        if (isMobile) setOpenMobile(false);
        onActivate?.();
        // A bookmark hands its URL to the browser page, then opens that page;
        // the URL never travels in the path or query string.
        if (leaf.kind === "link" && leaf.url) {
          requestBrowserOpen(leaf.url);
          navigate("/browser");
          return;
        }
        navigate(leaf.href);
      }}
    >
      <Icon
        className="size-4 shrink-0"
        style={leaf.iconColor ? { color: leaf.iconColor } : undefined}
      />
      <span className="truncate">{leaf.label}</span>
    </a>
  );

  if (sub) {
    return (
      <SidebarMenuSubItem>
        <SidebarMenuSubButton asChild isActive={active} className={className}>
          {link}
        </SidebarMenuSubButton>
      </SidebarMenuSubItem>
    );
  }

  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        asChild
        tooltip={showTooltip ? leaf.label : undefined}
        isActive={active}
        className={className}
      >
        {link}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/**
 * A first-level entry that holds the second level.
 *
 * While one of its children is the page being shown, the row folds and unfolds
 * the children — the page stays where it is. From anywhere else it opens the
 * default child. The separate disclosure never navigates.
 */
function ParentEntry({
  parent,
  activeChildId,
}: {
  parent: ResolvedParent;
  activeChildId: string | null;
}) {
  const { navigate } = useRouter();
  const { state, isMobile, setOpenMobile } = useSidebar();
  const { t } = useAppTranslation();
  const listId = useId();
  const triggerId = `${listId}-trigger`;
  const content = useRef<HTMLDivElement>(null);
  const preview = useRef(false);
  const target = parent.children.find((child) => child.id === parent.defaultChildId);
  const focusLink = () =>
    (
      content.current?.querySelector<HTMLAnchorElement>("a[aria-current]") ??
      content.current?.querySelector("a")
    )?.focus();
  const [open, setOpen] = useState<boolean | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const containsActive = activeChildId !== null;
  const expanded = open ?? containsActive;
  const collapsed = !isMobile && state === "collapsed";

  const cancelClose = () => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };
  const scheduleClose = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => {
      if (!content.current?.contains(document.activeElement)) setPopoverOpen(false);
    }, 180);
  };
  useEffect(() => {
    if (!collapsed) {
      if (closeTimer.current) {
        clearTimeout(closeTimer.current);
        closeTimer.current = null;
      }
      setPopoverOpen(false);
    }
    return () => {
      if (closeTimer.current) clearTimeout(closeTimer.current);
    };
  }, [collapsed]);

  const marked = containsActive && (collapsed || !expanded);
  const Icon = parent.icon ?? Package;
  const label = (
    <>
      <Icon
        className="size-4 shrink-0"
        style={parent.iconColor ? { color: parent.iconColor } : undefined}
      />
      <span className="truncate">{parent.name}</span>
      {marked && (
        <>
          <span aria-hidden className="absolute inset-y-2 left-0 border-l-2 border-current" />
          <span className="sr-only">{t("shell.contains")}</span>
        </>
      )}
    </>
  );
  if (collapsed) {
    const sorted = target
      ? [target, ...parent.children.filter((child) => child !== target)]
      : parent.children;
    return (
      <SidebarMenuItem>
        <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
          <PopoverTrigger asChild>
            <SidebarMenuButton
              id={triggerId}
              title={parent.name}
              isActive={marked}
              onMouseEnter={() => {
                cancelClose();
                if (!popoverOpen) {
                  preview.current = true;
                  setPopoverOpen(true);
                }
              }}
              onMouseLeave={scheduleClose}
              onClick={(event) => {
                cancelClose();
                preview.current = false;
                if (popoverOpen) {
                  event.preventDefault();
                  focusLink();
                }
              }}
            >
              {label}
            </SidebarMenuButton>
          </PopoverTrigger>
          <PopoverContent
            ref={content}
            aria-label={parent.name}
            side="right"
            align="start"
            sideOffset={8}
            className="max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) overflow-y-auto p-2"
            onMouseEnter={cancelClose}
            onMouseLeave={scheduleClose}
            onFocusCapture={() => {
              cancelClose();
              preview.current = false;
            }}
            onBlurCapture={(event) => {
              if (
                !event.currentTarget.contains(event.relatedTarget as Node | null) &&
                !event.currentTarget.matches(":hover")
              ) {
                setPopoverOpen(false);
              }
            }}
            onEscapeKeyDown={(event) => {
              event.preventDefault();
              preview.current = false;
              setPopoverOpen(false);
              document.getElementById(triggerId)?.focus();
            }}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              if (!preview.current) focusLink();
            }}
            onCloseAutoFocus={(event) => {
              if (preview.current) event.preventDefault();
              preview.current = false;
            }}
          >
            <div className="px-2 pb-1 text-xs font-medium wrap-anywhere">{parent.name}</div>
            <SidebarMenu>
              {sorted.map((child) => (
                <LeafEntry
                  key={child.id}
                  leaf={
                    child === target
                      ? { ...child, label: t("shell.default", { name: child.label }) }
                      : child
                  }
                  active={child.id === activeChildId}
                  sub={false}
                  showTooltip={false}
                  onActivate={() => setPopoverOpen(false)}
                />
              ))}
            </SidebarMenu>
          </PopoverContent>
        </Popover>
      </SidebarMenuItem>
    );
  }
  const disclosure = t(expanded ? "shell.collapse" : "shell.expand", { name: parent.name });
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        className="pr-9"
        title={parent.name}
        isActive={marked}
        onClick={(event) => {
          if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
          if (containsActive || !target) {
            setOpen(!expanded);
            return;
          }
          setOpen(true);
          if (isMobile) setOpenMobile(false);
          if (target.kind === "link" && target.url) {
            requestBrowserOpen(target.url);
            navigate("/browser");
          } else navigate(target.href);
        }}
      >
        {label}
      </SidebarMenuButton>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="focus-visible:outline-foreground absolute top-1 right-1 focus-visible:outline-2 focus-visible:-outline-offset-2"
        title={disclosure}
        aria-label={disclosure}
        aria-controls={listId}
        aria-expanded={expanded}
        onClick={() => setOpen(!expanded)}
      >
        <ChevronRight
          className={cn(
            "transition-transform motion-reduce:transition-none",
            expanded && "rotate-90"
          )}
        />
      </Button>
      <div id={listId} hidden={!expanded}>
        {expanded && (
          <SidebarMenuSub>
            {parent.children.map((child) => (
              <LeafEntry key={child.id} leaf={child} active={child.id === activeChildId} sub />
            ))}
          </SidebarMenuSub>
        )}
      </div>
    </SidebarMenuItem>
  );
}
