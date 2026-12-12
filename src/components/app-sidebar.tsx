import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { ChevronRight, ChevronsUpDown, LogOut, Package, Sparkles, UserRound } from "lucide-react";
import { CONFIG_CHANGED_EVENT, getConfig } from "@/commands";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import { appRoutes, getAppRouteByPath } from "@/lib/app-routes";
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
};

const sidebarUser = {
  name: "Guest User",
  email: "guest@wingharness.local",
  initials: "GU",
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

export function AppSidebar({ activePath }: AppSidebarProps) {
  const { search } = useRouter();
  const activePluginId = new URLSearchParams(search).get("id");
  const { config } = useSidebarStore();
  const { plugins } = usePluginsStore();
  const { byName: customIcons } = useCustomIcons();
  const { links } = useBrowserLinks();

  // Routes resolve from the static table, plugins from the store, and bookmarks
  // from `links.json`, so an entry whose target is gone simply does not appear.
  const groups = useMemo(
    () => (config ? resolveSidebar(config, appRoutes, plugins, customIcons, links) : []),
    [config, plugins, customIcons, links]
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
  const activeLabel = activeLeaf?.label ?? getAppRouteByPath(activePath).navLabel;

  // Standalone is the default and hides the account; networked mode shows the
  // guest placeholder. The settings window saves the mode, so the footer is
  // redrawn when it announces the change.
  const [networked, setNetworked] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () => {
      getConfig()
        .then((next) => {
          if (alive) setNetworked(next.config.networked);
        })
        .catch((error: unknown) => {
          console.error("Failed to load the run mode:", error);
        });
    };
    load();
    const unlisten = listen(CONFIG_CHANGED_EVENT, load);
    return () => {
      alive = false;
      unlisten.then((fn) => fn());
    };
  }, []);

  return (
    <Sidebar
      collapsible="icon"
      className="top-8 h-[calc(100svh-2rem)] overflow-hidden rounded-bl-lg"
    >
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" tooltip={activeLabel}>
              <img src={logo} alt="" className="size-8 rounded-lg" />
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-semibold">WingHarness</span>
                <span className="text-muted-foreground truncate text-xs">{activeLabel}</span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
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
          <SidebarUserMenu />
        </SidebarFooter>
      )}
      <SidebarRail />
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
}: {
  leaf: ResolvedLeaf;
  active: boolean;
  sub: boolean;
  showTooltip?: boolean;
}) {
  const { navigate } = useRouter();
  const Icon = leaf.icon;
  const className = cn(active && "font-medium");

  const link = (
    <a
      href={leaf.href}
      onClick={(event) => {
        if (!isPlainLeftClick(event)) return;
        event.preventDefault();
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
 * default child, since a parent has no page of its own. The row is never
 * highlighted: that is the leaf's job.
 */
function ParentEntry({
  parent,
  activeChildId,
}: {
  parent: ResolvedParent;
  activeChildId: string | null;
}) {
  const { navigate } = useRouter();
  const { state } = useSidebar();
  const [open, setOpen] = useState<boolean | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const containsActive = activeChildId !== null;
  const expanded = open ?? containsActive;
  const collapsed = state === "collapsed";

  const cancelClose = () => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };
  const scheduleClose = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => setPopoverOpen(false), 120);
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

  const onClick = () => {
    if (containsActive) {
      setOpen(!expanded);
      return;
    }

    setOpen(true);
    const target = parent.children.find((child) => child.id === parent.defaultChildId);
    if (target) navigate(target.href);
  };

  const submenu = (
    <div
      className="flex min-w-44 flex-col"
      onMouseEnter={cancelClose}
      onMouseLeave={scheduleClose}
      onClick={() => setPopoverOpen(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          setPopoverOpen(false);
        }
      }}
    >
      <div className="text-muted-foreground px-2 pb-1 text-xs font-medium">{parent.name}</div>
      <div className="flex flex-col gap-1">
        {parent.children.map((child) => (
          <LeafEntry
            key={child.id}
            leaf={child}
            active={child.id === activeChildId}
            sub={false}
            showTooltip={false}
          />
        ))}
      </div>
    </div>
  );

  const Icon = parent.icon ?? Package;
  const trigger = (
    <SidebarMenuButton
      tooltip={parent.children.length === 0 ? parent.name : undefined}
      onClick={onClick}
      onMouseEnter={() => {
        cancelClose();
        if (collapsed) setPopoverOpen(true);
      }}
      onMouseLeave={scheduleClose}
      onFocus={() => {
        if (collapsed) setPopoverOpen(true);
      }}
      aria-haspopup={collapsed ? "menu" : undefined}
      aria-expanded={collapsed ? popoverOpen : expanded}
    >
      <Icon
        className="size-4 shrink-0"
        style={parent.iconColor ? { color: parent.iconColor } : undefined}
      />
      <span className="truncate">{parent.name}</span>
      <span
        role="button"
        aria-label={expanded ? "Collapse" : "Expand"}
        aria-expanded={expanded}
        className="hover:bg-sidebar-accent-foreground/10 ms-auto -me-1 flex size-6 shrink-0 items-center justify-center rounded-md group-data-[collapsible=icon]:hidden"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOpen(!expanded);
        }}
      >
        <ChevronRight className={cn("size-4 transition-transform", expanded && "rotate-90")} />
      </span>
    </SidebarMenuButton>
  );

  return (
    <SidebarMenuItem>
      {collapsed ? (
        <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
          <PopoverContent
            side="right"
            align="start"
            sideOffset={8}
            onMouseEnter={cancelClose}
            onMouseLeave={scheduleClose}
            onOpenAutoFocus={(event) => event.preventDefault()}
          >
            {submenu}
          </PopoverContent>
        </Popover>
      ) : (
        <>
          {trigger}
          {expanded && (
            <SidebarMenuSub>
              {parent.children.map((child) => (
                <LeafEntry key={child.id} leaf={child} active={child.id === activeChildId} sub />
              ))}
            </SidebarMenuSub>
          )}
        </>
      )}
    </SidebarMenuItem>
  );
}

function SidebarUserMenu() {
  const { isMobile } = useSidebar();

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              <div className="bg-sidebar-primary text-sidebar-primary-foreground flex aspect-square size-8 items-center justify-center rounded-full text-xs font-semibold">
                {sidebarUser.initials}
              </div>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-semibold">{sidebarUser.name}</span>
                <span className="text-muted-foreground truncate text-xs">{sidebarUser.email}</span>
              </div>
              <ChevronsUpDown className="ml-auto size-4" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
            side={isMobile ? "bottom" : "right"}
            align="end"
            sideOffset={4}
          >
            <DropdownMenuLabel className="p-0 font-normal">
              <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                <div className="bg-sidebar-primary text-sidebar-primary-foreground flex aspect-square size-8 items-center justify-center rounded-full text-xs font-semibold">
                  {sidebarUser.initials}
                </div>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-semibold">{sidebarUser.name}</span>
                  <span className="text-muted-foreground truncate text-xs">
                    {sidebarUser.email}
                  </span>
                </div>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem>
                <UserRound />
                用户中心
              </DropdownMenuItem>
              <DropdownMenuItem>
                <Sparkles />
                升级用户
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem>
              <LogOut />
              退出登录
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
