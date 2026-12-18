import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowLeft,
  Pin,
  Boxes,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  FolderOpen,
  Loader2,
  LogOut,
  Power,
  RadioTower,
  Settings,
  ShieldCheck,
  SquareArrowOutUpRight,
  Zap,
  type LucideIcon,
} from "lucide-react";
import {
  agentStatus,
  clashApply,
  clashConnections,
  clashCoreStart,
  clashCoreStatus,
  clashCoreStop,
  clashProfileList,
  clashProfileSelect,
  clashProxies,
  clashProxySelect,
  clashRuntime,
  clashSetMode,
  clashSysProxy,
  clashSysProxySet,
  frpConnectionsList,
  frpProfilesList,
  inspectFile,
  openPath,
  openPreview,
  quitApp,
  setAgentEnabled,
  setTrayMenuExpanded,
  trayAppsList,
  type AgentStatus,
  type ClashConnectionsView,
  type ClashCoreStatus,
  type ClashProfile,
  type ClashProxiesView,
  type ClashProxyGroup,
  type ClashProxyNode,
  type ClashRuntime,
  type ClashSysProxyStatus,
  type TrayApp,
  type TrayAppsView,
  type TrayMenuLayout,
} from "@/commands";
import { isActiveProcessState } from "@/components/frp/state-badge";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/sonner";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { groupsForMode, isSelectable, toneClass } from "@/pages/clash/nodes";
import { formatBytes, niceCeiling, smoothRate } from "@/pages/clash/shared";
import type { TrafficPoint } from "@/pages/clash/traffic-chart";
import { SCOOP_TAB_EVENT } from "@/lib/scoop-tabs";
import { notifyTrayFailure } from "@/lib/tray-feedback";
import { cn } from "@/lib/utils";
import { createWindow, showWindow } from "@/lib/window";
import { AppsPanel } from "./apps-panel";
import { FrpPanel } from "./frp-panel";
import { TaskManagerRow } from "./task-manager-row";
import { Button } from "@/components/ui/button";
import { Feedback } from "./feedback";
import { useDrillFocus } from "./use-drill-focus";

/** How long the pointer must rest on the Clash row before the flyout opens. */
const OPEN_DELAY_MS = 140;
/** Grace period for crossing the seam between the menu and the flyout. */
const CLOSE_DELAY_MS = 220;
/** How long a click-closed flyout ignores hover while the window resizes. */
const HOVER_MUTE_MS = 500;
/** The flyout polls only while it is on screen. */
const POLL_MS = 3000;
/** The core's counters are cumulative; speeds are differences between samples. */
const TRAFFIC_POLL_MS = 1000;
/** A minute of one-second samples, the sparkline's whole window. */
const TRAFFIC_SAMPLES = 60;

type Side = TrayMenuLayout["side"];
type Vertical = TrayMenuLayout["vertical"];
/** Which row's flyout the popup is showing. */
type Panel = "apps" | "clash" | "frp";

/**
 * The tray's right-click menu, shown in its own frameless, transparent window.
 *
 * Rust owns the window: it sizes it to the row geometry in
 * `src-tauri/src/plugins/tray_popup.rs`, positions it against the tray icon, and
 * hides it on blur. All this page does is draw the rows, run their actions, and
 * grow the window into the Clash flyout when the pointer rests on the Clash row.
 */
export default function TrayMenuPage() {
  const { t } = useAppTranslation();
  const appWindow = getCurrentWebviewWindow();

  // ── Clash state ──────────────────────────────────────────────────────────

  const [core, setCore] = useState<ClashCoreStatus | null>(null);
  const [runtime, setRuntime] = useState<ClashRuntime | null>(null);
  const [sysProxy, setSysProxy] = useState<ClashSysProxyStatus | null>(null);
  const [profiles, setProfiles] = useState<ClashProfile[] | null>(null);
  const [proxies, setProxies] = useState<ClashProxiesView | null>(null);
  const [connections, setConnections] = useState<ClashConnectionsView | null>(null);
  const [samples, setSamples] = useState<TrafficPoint[]>([]);
  const [speeds, setSpeeds] = useState({ up: 0, down: 0 });
  const [path, setPath] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The space agent; null when it cannot report yet, which disables the row. */
  const [agent, setAgent] = useState<AgentStatus | null>(null);
  /** Only the newest load may write state; a slow poll must not undo a switch. */
  const requestId = useRef(0);
  /** The previous counters every rate is measured against. */
  const baseline = useRef<{ at: number; up: number; down: number } | null>(null);
  /** The rates last shown; a raw one-second delta is too jumpy to draw. */
  const smoothed = useRef<{ up: number; down: number } | null>(null);
  const drill = useDrillFocus(path.length);
  const pendingLaunch = useRef<symbol | null>(null);
  const [notice, setNotice] = useState<{
    message: string;
    detail: string;
    retry?: () => void;
  } | null>(null);
  const [failures, setFailures] = useState<Record<string, string>>({});
  const load = useCallback(async () => {
    const id = ++requestId.current;
    const apply = async <T,>(key: string, pending: Promise<T>, write: (value: T) => void) => {
      try {
        const value = await pending;
        if (id !== requestId.current) return;
        write(value);
        setFailures((prev) => {
          if (!(key in prev)) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      } catch (cause) {
        if (id === requestId.current) setFailures((prev) => ({ ...prev, [key]: String(cause) }));
      }
    };
    await Promise.all([
      apply("core", clashCoreStatus(), setCore),
      apply("runtime", clashRuntime(), setRuntime),
      apply("sysProxy", clashSysProxy(), setSysProxy),
      apply("profiles", clashProfileList(), setProfiles),
      apply("proxies", clashProxies(), setProxies),
    ]);
  }, []);

  // ── Apps ─────────────────────────────────────────────────────────────────

  /** The apps behind the second-level menu; null until the first read lands. */
  const [apps, setApps] = useState<TrayAppsView | null>(null);
  const [appsError, setAppsError] = useState<string | null>(null);
  const appsRequest = useRef(0);
  const loadApps = useCallback(async () => {
    const id = ++appsRequest.current;
    try {
      const view = await trayAppsList();
      if (id !== appsRequest.current) return;
      setApps(view);
      setAppsError(null);
    } catch (cause) {
      if (id === appsRequest.current) setAppsError(String(cause));
    }
  }, []);

  // ── FRP summary ──────────────────────────────────────────────────────────

  /** What the FRP row shows while its flyout is closed. */
  const [frpSummary, setFrpSummary] = useState<{ running: number; total: number } | null>(null);

  const loadFrp = useCallback(async () => {
    try {
      const [view, connections] = await Promise.all([frpProfilesList(), frpConnectionsList()]);
      setFrpSummary({
        running: view.profiles.filter((profile) =>
          isActiveProcessState(
            connections.find((entry) => entry.profileId === profile.id)?.state ?? "stopped"
          )
        ).length,
        total: view.profiles.length,
      });
    } catch {
      // The flyout reports its own failures; the row keeps its last count.
    }
  }, []);

  // ── Space agent ──────────────────────────────────────────────────────────

  const loadAgent = useCallback(async () => {
    try {
      setAgent(await agentStatus());
    } catch {
      // The agent could not report its state; leave the row disabled.
      setAgent(null);
    }
  }, []);

  // ── Flyout geometry ──────────────────────────────────────────────────────

  const [panel, setPanel] = useState<Panel | null>(null);
  const triggers = useRef<Partial<Record<Panel, HTMLButtonElement | null>>>({});
  const flyout = useRef<HTMLDivElement>(null);
  const opening = useRef(0);
  const focusPanel = useRef(false);
  useLayoutEffect(() => {
    if (panel && focusPanel.current) {
      flyout.current?.focus();
      focusPanel.current = false;
    }
  }, [panel]);
  /**
   * A pinned flyout survives the pointer leaving the window; a hovered one
   * collapses as soon as it does. Clicking a row pins its flyout, clicking it
   * again (or clicking anywhere outside the popup) lets go.
   */
  const [pinned, setPinned] = useState(false);
  /**
   * Closing by click happens with the pointer still resting on the row.
   * Shrinking the window moves the card out from under it for a frame, which
   * Chromium reports as leave-then-enter — without this the flyout reopens on
   * its own a moment after it was closed. Set to a deadline rather than a flag
   * so a genuine hover later on still works.
   */
  const hoverMutedUntil = useRef(0);
  /** Which row the pointer is on right now, if any. */
  const overRow = useRef<Panel | null>(null);
  const [side, setSide] = useState<Side>("left");
  const [vertical, setVertical] = useState<Vertical>("up");
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);

  const cancelOpen = useCallback(() => {
    if (openTimer.current !== null) {
      window.clearTimeout(openTimer.current);
      openTimer.current = null;
    }
  }, []);

  const cancelClose = useCallback(() => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  const open = useCallback(
    async (which: Panel, pin: boolean, keyboard = false) => {
      cancelOpen();
      cancelClose();
      const id = ++opening.current;
      try {
        const layout = await setTrayMenuExpanded(true);
        if (id !== opening.current) return;
        focusPanel.current = keyboard;
        setPath([]);
        setSide(layout.side);
        setVertical(layout.vertical);
        setPanel(which);
        setPinned(pin);
      } catch (cause) {
        if (id === opening.current)
          setNotice({
            message: t("tray.expandFailed", { name: t(`tray.${which}`) }),
            detail: String(cause),
            retry: () => triggers.current[which]?.click(),
          });
      }
    },
    [cancelClose, cancelOpen, t]
  );

  const close = useCallback(async () => {
    cancelOpen();
    cancelClose();
    // Collapsing under the pointer moves the card out from under it for a
    // frame, which Chromium reports as leave-then-enter on the row. Mute hover
    // there so the flyout does not reopen by itself.
    if (overRow.current !== null) hoverMutedUntil.current = Date.now() + HOVER_MUTE_MS;
    opening.current++;
    setPanel(null);
    setPinned(false);
    setPath([]);
    setError(null);
    try {
      await setTrayMenuExpanded(false);
    } catch {
      // The window may already be hidden; the next open resets its size anyway.
    }
  }, [cancelClose, cancelOpen]);

  const scheduleOpen = useCallback(
    (which: Panel) => {
      if (panel === which || openTimer.current !== null) return;
      if (Date.now() < hoverMutedUntil.current) return;
      openTimer.current = window.setTimeout(() => {
        openTimer.current = null;
        if (!flyout.current?.contains(document.activeElement)) void open(which, false);
      }, OPEN_DELAY_MS);
    },
    [open, panel]
  );

  const scheduleClose = useCallback(() => {
    if (panel === null || pinned || closeTimer.current !== null) return;
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      if (!flyout.current?.contains(document.activeElement)) void close();
    }, CLOSE_DELAY_MS);
  }, [close, panel, pinned]);

  // The window stays alive while hidden, so its state is stale on the next
  // open; Rust announces every open and this resets it before it is visible.
  useEffect(() => {
    void load();
    void loadApps();
    void loadFrp();
    void loadAgent();
    const unlisten = listen("tray-menu:opened", () => {
      // A late launch result must not dismiss a newly opened menu.
      pendingLaunch.current = null;
      cancelOpen();
      cancelClose();
      opening.current++;
      setPanel(null);
      setPinned(false);
      setPath([]);

      setError(null);
      void load();
      void loadApps();
      void loadFrp();
      void loadAgent();
    });
    return () => {
      void unlisten.then((off) => off());
    };
  }, [cancelClose, cancelOpen, load, loadAgent, loadApps, loadFrp]);

  useEffect(() => {
    if (panel !== "clash") return;
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [panel, load]);

  useEffect(() => {
    if (panel === "frp") void loadFrp();
  }, [loadFrp, panel]);

  // The apps list is the one piece of the menu the settings page can change
  // while the window is alive, so the flyout re-reads it whenever it opens.
  useEffect(() => {
    if (panel === "apps") void loadApps();
  }, [loadApps, panel]);

  const running = Boolean(core?.running);
  const failed = [
    [t("tray.clashPanel.core"), failures.core, core],
    [t("tray.clashPanel.profiles"), failures.profiles, profiles],
    [t("clash.runtime.sysProxy"), failures.sysProxy, sysProxy],
    [t("clash.runtime.mode"), running && failures.runtime, runtime],
    [
      t("tray.clashPanel.proxies"),
      running && runtime?.mode !== "direct" && failures.proxies,
      proxies,
    ],
  ].filter(([, reason]) => reason);
  const unknown = t("tray.unknown");
  /** How many apps the second-level menu lists: the pinned and the rest, minus
      the ones the user hid. */
  const visibleAppCount = apps
    ? apps.apps.filter((app) => !apps.hidden.includes(app.id)).length
    : 0;
  /** The core is mid start/stop: the header reports that instead of a state. */
  const coreBusy = busy === "core";
  const statusText = !core
    ? failures.core
      ? unknown
      : t("tray.clashPanel.loading")
    : coreBusy
      ? running
        ? t("tray.clashPanel.stopping")
        : t("tray.clashPanel.starting")
      : running
        ? t("tray.clashPanel.on")
        : t("tray.clashPanel.off");

  // The counters are cumulative, so a speed is the difference between two
  // samples. Sampling stops with the flyout — nothing draws it while closed.
  useEffect(() => {
    baseline.current = null;
    smoothed.current = null;
    setConnections(null);
    setSamples([]);
    setSpeeds({ up: 0, down: 0 });
    if (panel !== "clash" || !running) return;

    let cancelled = false;
    let sampling = false;

    const tick = async () => {
      if (sampling) return;
      sampling = true;
      try {
        const next = await clashConnections();
        if (cancelled) return;
        setConnections(next);

        const now = Date.now();
        const previous = baseline.current;
        baseline.current = { at: now, up: next.uploadTotal, down: next.downloadTotal };
        if (!previous) return;

        const seconds = (now - previous.at) / 1000;
        if (seconds <= 0) return;
        const rawUp = Math.max(0, next.uploadTotal - previous.up) / seconds;
        const rawDown = Math.max(0, next.downloadTotal - previous.down) / seconds;
        const prior = smoothed.current;
        const up = prior ? smoothRate(prior.up, rawUp, seconds) : rawUp;
        const down = prior ? smoothRate(prior.down, rawDown, seconds) : rawDown;
        smoothed.current = { up, down };
        setSpeeds({ up, down });
        setSamples((current) => [...current.slice(-(TRAFFIC_SAMPLES - 1)), { at: now, up, down }]);
      } catch {
        // A stopped core resets its counters; keeping the old baseline would
        // report a burst the moment it comes back.
        if (!cancelled) {
          baseline.current = null;
          smoothed.current = null;
        }
      } finally {
        sampling = false;
      }
    };

    void tick();
    const timer = window.setInterval(() => void tick(), TRAFFIC_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [panel, running]);

  const groupNames = useMemo(
    () => new Set(proxies?.groups.map((group) => group.name) ?? []),
    [proxies]
  );
  const currentGroup = useMemo(() => {
    if (path.length === 0) return null;
    return proxies?.groups.find((group) => group.name === path[path.length - 1]) ?? null;
  }, [path, proxies]);

  // A profile switch can drop the group the flyout is looking at.
  useEffect(() => {
    if (path.length > 0 && proxies && !currentGroup) setPath([]);
  }, [currentGroup, path.length, proxies]);

  // ── Actions ──────────────────────────────────────────────────────────────

  const runAction = useCallback(
    async (key: string, action: () => Promise<unknown>) => {
      if (busy !== null) return;
      setBusy(key);
      setError(null);
      try {
        await action();
      } catch (cause) {
        setError(String(cause));
      } finally {
        setBusy(null);
        await load();
      }
    },
    [busy, load]
  );

  const toggleCore = useCallback(() => {
    void runAction("core", () => (running ? clashCoreStop() : clashCoreStart()));
  }, [runAction, running]);

  const toggleSysProxy = useCallback(() => {
    if (!sysProxy) return;
    void runAction("sysproxy", () => clashSysProxySet(!sysProxy.desired));
  }, [runAction, sysProxy]);

  const changeMode = useCallback(
    (mode: string) => {
      void runAction("mode", () => clashSetMode(mode));
    },
    [runAction]
  );

  const selectProfile = useCallback(
    (profile: ClashProfile) => {
      if (profile.active) return;
      void runAction(`profile:${profile.id}`, async () => {
        await clashProfileSelect(profile.id);
        // Selecting only records the choice; the next start would still use the
        // old compiled output, so compile and hot-reload right away.
        await clashApply(false);
        setPath([]);
      });
    },
    [runAction]
  );

  const selectProxy = useCallback(
    async (group: ClashProxyGroup, member: ClashProxyNode) => {
      if (busy !== null || !isSelectable(group) || group.now === member.name) return;
      setBusy(`proxy:${group.name}`);
      setError(null);
      try {
        await clashProxySelect(group.name, member.name);
        // The core switched immediately; show it before the next poll lands.
        setProxies(
          (prev) =>
            prev && {
              ...prev,
              groups: prev.groups.map((item) =>
                item.name === group.name ? { ...item, now: member.name } : item
              ),
            }
        );
      } catch (cause) {
        setError(String(cause));
      } finally {
        setBusy(null);
      }
    },
    [busy]
  );

  // ── Menu actions ─────────────────────────────────────────────────────────

  const reportFailure = (message: string, cause: unknown, retry?: () => void) => {
    setNotice({ message, detail: String(cause), retry });
    // A native file picker can trigger blur-to-hide before the action settles.
    void appWindow
      .isVisible()
      .then((visible) => {
        if (!visible) notifyTrayFailure();
      })
      .catch((error: unknown) => console.error("Failed to relay a tray notice:", error));
  };

  // Hide first, then act: the other way round leaves the popup painted over
  // whatever the action just opened.
  const run = (action: () => void | Promise<void>) => {
    void appWindow
      .hide()
      .then(action)
      .catch((cause) => reportFailure(t("tray.actionFailed"), cause));
  };

  const openSettings = () =>
    createWindow("settings", {
      title: t("settings.title"),
      url: "/settings",
      width: 720,
      height: 600,
      minWidth: 560,
      minHeight: 480,
      resizable: true,
      maximizable: true,
      minimizable: false,
      decorations: false,
      transparent: true,
      shadow: false,
      center: true,
    });

  const togglePreview = async () => {
    if (!agent || busy !== null) return;
    setBusy("preview");
    setNotice(null);
    try {
      setAgent(await setAgentEnabled(!agent.enabled));
    } catch (cause) {
      reportFailure(t("tray.previewFailed"), cause);
    } finally {
      setBusy(null);
    }
  };
  // Keep failures visible unless native blur already dismissed the menu.
  // Never show or focus it again, and never retry a launch just because hiding failed.
  const runLaunch = async (message: string, action: () => Promise<void>) => {
    if (pendingLaunch.current) return;
    const launch = Symbol();
    pendingLaunch.current = launch;
    setNotice(null);
    try {
      await action();
    } catch (cause) {
      if (pendingLaunch.current === launch) {
        pendingLaunch.current = null;
        reportFailure(message, cause, () => void runLaunch(message, action));
      }
      return;
    }
    if (pendingLaunch.current !== launch) return;
    pendingLaunch.current = null;
    void appWindow.hide().catch((cause) => reportFailure(t("tray.actionFailed"), cause));
  };
  const openFile = () =>
    void runLaunch(t("tray.fileFailed"), async () => {
      const picked = await openFileDialog({ multiple: false, title: t("tray.openFile") });
      if (typeof picked !== "string") return;
      await inspectFile(picked);
      await openPreview([picked]);
    });
  const launchApp = (app: TrayApp) =>
    void runLaunch(t("tray.launchFailed", { name: app.displayName }), () => openPath(app.path));

  // The curation is the Scoop page's tray tab: this only has to bring the main
  // window forward and tell it where to go. The window is hidden rather than
  // destroyed when it closes, so its router is still there to hear this. The
  // event covers the case where the URL is already `/scoop?tab=tray` — a
  // navigation to the current URL is deliberately a no-op.
  const editApps = () => {
    run(async () => {
      await showWindow("main");
      await emitTo("main", "app:navigate", "/scoop?tab=tray");
      await emitTo("main", SCOOP_TAB_EVENT, "tray");
    });
  };

  /**
   * Hover and click behaviour shared by the rows that own a flyout. Moving
   * between them swaps the panel in place; clicking pins, and clicking the
   * pinned row again closes it.
   */
  const flyoutRow = (which: Panel) => ({
    trigger: (node: HTMLButtonElement | null) => {
      triggers.current[which] = node;
    },
    expanded: panel === which,
    pinned: panel === which && pinned,
    controls: `tray-${which}`,
    enter: () => {
      if (panel === which) {
        cancelClose();
        setPinned(true);
        flyout.current?.focus();
      } else void open(which, true, true);
    },
    onMouseEnter: () => {
      overRow.current = which;
      // Coming back from the card keeps it open.
      cancelClose();
      scheduleOpen(which);
    },
    onMouseLeave: () => {
      overRow.current = null;
      cancelOpen();
      // Leaving the row for the flyout is fine — entering the card cancels
      // this again. Leaving it for the rest of the menu is leaving, so the
      // flyout goes.
      scheduleClose();
    },
    onSelect: (keyboard: boolean) => {
      if (panel !== which) void open(which, true, keyboard);
      else if (keyboard) {
        setPinned(true);
        flyout.current?.focus();
      } else if (!pinned) setPinned(true);
      else void close();
    },
  });

  // Rust never sees this keystroke — the window has no native menu to absorb
  // it — so Escape is handled here. It backs out of the flyout before it closes
  // the whole menu.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (
        event.key !== "Escape" &&
        !(
          flyout.current?.contains(document.activeElement) &&
          event.key === (side === "left" ? "ArrowRight" : "ArrowLeft")
        )
      )
        return;
      event.preventDefault();
      if (event.repeat) return;
      const back = flyout.current?.querySelector<HTMLButtonElement>("[data-back]");
      if (back) back.click();
      else if (panel) {
        triggers.current[panel]?.focus();
        void close();
      } else {
        opening.current++;
        cancelOpen();
        void appWindow.hide();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [appWindow, close, panel, side, cancelOpen]);

  // ── Flyout ───────────────────────────────────────────────────────────────

  const proxyList = (() => {
    const hint = (text: string) => (
      <p className="text-muted-foreground flex h-full items-center justify-center px-3 text-center text-xs leading-relaxed">
        {text}
      </p>
    );

    if (!core) return hint(statusText);
    if (!running) return hint(t("clash.proxy.offline"));
    if (runtime?.mode === "direct") return hint(t("clash.proxy.directMode"));
    if (!proxies) {
      return hint(
        failures.proxies ? t("tray.clashPanel.proxiesFailed") : t("tray.clashPanel.loading")
      );
    }

    if (currentGroup) {
      const selectable = isSelectable(currentGroup);
      return currentGroup.members.map((member) => (
        <MemberRow
          key={member.name}
          member={member}
          active={member.name === currentGroup.now}
          selectable={selectable}
          busy={busy === `proxy:${currentGroup.name}`}
          nested={groupNames.has(member.name)}
          onSelect={() => void selectProxy(currentGroup, member)}
          onDrill={() => {
            drill.target.current = "";
            setPath((prev) => [...prev, member.name]);
          }}
        />
      ));
    }

    const groups = groupsForMode(proxies, runtime?.mode ?? "rule");
    if (groups.length === 0) return hint(t("clash.proxy.empty"));
    return groups.map((group) => (
      <GroupRow
        key={group.name}
        group={group}
        onOpen={() => {
          drill.target.current = "";
          setPath([group.name]);
        }}
      />
    ));
  })();

  const clashPanel = (
    <section
      // The card, not the window, owns the hover: the window also holds the
      // menu column, and moving back onto it has to count as leaving.
      onMouseEnter={cancelClose}
      onMouseLeave={scheduleClose}
      className="bg-popover text-popover-foreground border-border flex h-[460px] w-[340px] shrink-0 flex-col overflow-hidden rounded-md border select-none"
    >
      <header className="flex h-9 shrink-0 items-center gap-2 border-b px-3">
        <Zap className="text-muted-foreground size-4" />
        <span id="tray-clash-title" className="text-sm font-medium">
          {t("tray.clash")}
        </span>
        {coreBusy ? (
          <Loader2 className="text-muted-foreground ml-auto size-3 animate-spin" />
        ) : (
          <span
            className={cn(
              "ml-auto size-1.5 rounded-full",
              running ? "bg-emerald-500" : "bg-muted-foreground/40"
            )}
          />
        )}
        <span className="text-muted-foreground text-[11px]">{statusText}</span>
      </header>

      <div className="flex shrink-0 flex-col gap-0.5 border-b p-1.5">
        <ToggleRow
          icon={Power}
          label={t("tray.clashPanel.core")}
          checked={running}
          disabled={busy !== null || !core || !!failures.core}
          trailing={
            core && !core.binary.found ? (
              <span className="text-popover-foreground truncate text-[10px]">
                {t("clash.core.missing")}
              </span>
            ) : busy === "core" ? (
              <Loader2 className="text-muted-foreground size-3 animate-spin" />
            ) : null
          }
          onToggle={toggleCore}
        />
        <ToggleRow
          icon={ShieldCheck}
          label={t("clash.runtime.sysProxy")}
          checked={Boolean(sysProxy?.desired)}
          disabled={busy !== null || !!failures.sysProxy || !sysProxy?.supported}
          trailing={
            sysProxy?.enabled && sysProxy.server ? (
              <span className="text-popover-foreground truncate font-mono text-[10px]">
                {sysProxy.server}
              </span>
            ) : !sysProxy ? (
              <span>{unknown}</span>
            ) : !sysProxy.supported ? (
              <span className="text-popover-foreground truncate text-[10px]">
                {t("clash.runtime.unsupported")}
              </span>
            ) : null
          }
          onToggle={toggleSysProxy}
        />

        <div className="flex h-8 items-center gap-2 px-2">
          <span id="tray-mode" className="shrink-0 text-sm">
            {t("clash.runtime.mode")}
          </span>
          {runtime && running ? (
            <ModeSwitch value={runtime.mode} disabled={busy !== null} onChange={changeMode} />
          ) : (
            <span className="text-popover-foreground truncate text-[11px]">
              {core && !running
                ? t("clash.runtime.modeOffline")
                : failures.runtime
                  ? unknown
                  : t("tray.clashPanel.loading")}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 px-2 py-1">
          <span className="shrink-0 text-sm">{t("tray.clashPanel.profiles")}</span>
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {!profiles ? (
              <span className="text-xs">
                {failures.profiles ? unknown : t("tray.clashPanel.loading")}
              </span>
            ) : profiles.length === 0 ? (
              <span className="text-popover-foreground truncate text-[11px]">
                {t("tray.clashPanel.noProfiles")}
              </span>
            ) : (
              profiles.map((profile) => (
                <ProfileChip
                  key={profile.id}
                  profile={profile}
                  busy={busy === `profile:${profile.id}`}
                  disabled={busy !== null}
                  onSelect={() => selectProfile(profile)}
                />
              ))
            )}
          </div>
        </div>
      </div>

      {running && (
        <div className="shrink-0 border-b px-2 py-1.5">
          <div className="flex items-baseline gap-2 font-mono text-[11px] tabular-nums">
            <span className="text-popover-foreground">↑ {formatBytes(speeds.up)}/s</span>
            <span className="text-popover-foreground">↓ {formatBytes(speeds.down)}/s</span>
            <span className="text-popover-foreground ml-auto truncate">
              {t("clash.home.downloaded")} {formatBytes(connections?.downloadTotal ?? 0)}
            </span>
          </div>
          <TrafficSparkline points={samples} />
        </div>
      )}

      <div ref={drill.list} tabIndex={-1} className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-8 shrink-0 items-center gap-1 border-b px-2">
          {currentGroup && (
            <Button
              data-back
              variant="ghost"
              size="icon-xs"
              aria-label={t("tray.clashPanel.back")}
              title={t("tray.clashPanel.back")}
              onClick={() => {
                drill.target.current = currentGroup.name;
                setPath((prev) => prev.slice(0, -1));
              }}
            >
              <ArrowLeft className="size-3.5" />
            </Button>
          )}
          <span className="min-w-0 flex-1 truncate text-xs font-medium">
            {currentGroup?.name ?? t("tray.clashPanel.proxies")}
          </span>
          {currentGroup && (
            <span className="text-muted-foreground max-w-[50%] truncate text-[11px]">
              {currentGroup.now
                ? t("clash.proxy.groupNow", { name: currentGroup.now })
                : t("clash.proxy.automatic")}
            </span>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-1">{proxyList}</div>
      </div>

      {(error || failed.length > 0) && (
        <Feedback
          message={
            error
              ? t("tray.actionFailed")
              : failed.some(([, , value]) => value)
                ? t("tray.stale")
                : t("tray.readFailed")
          }
          detail={[error, ...failed.map(([label, reason]) => `${label}: ${reason}`)]
            .filter(Boolean)
            .join("\n")}
          retry={failed.length ? load : undefined}
          dismiss={error ? () => setError(null) : undefined}
        />
      )}
    </section>
  );

  const frpPanel = (
    <FrpPanel onMouseEnter={cancelClose} onMouseLeave={scheduleClose} onChanged={loadFrp} />
  );

  const appsPanel = (
    <AppsPanel
      view={apps}
      error={appsError}
      retry={loadApps}
      onMouseEnter={cancelClose}
      onMouseLeave={scheduleClose}
      onLaunch={launchApp}
      onEdit={editApps}
    />
  );

  const content =
    panel === "clash"
      ? clashPanel
      : panel === "frp"
        ? frpPanel
        : panel === "apps"
          ? appsPanel
          : null;
  const activePanel = panel && (
    <div
      id={`tray-${panel}`}
      ref={flyout}
      role="region"
      aria-labelledby={`tray-${panel}-title`}
      tabIndex={-1}
      onFocus={cancelClose}
      className="shrink-0 rounded-md"
    >
      {content}
    </div>
  );
  return (
    <ThemeProvider defaultTheme="system" storageKey="tauri-ui-theme">
      {/* Toasts paint inside this popup, which is only as wide as the menu, so
          they are narrowed to fit the column instead of the 356px default. */}
      <Toaster position="bottom-center" toastOptions={{ style: { width: 196 } }} />
      <div
        // The window is transparent and the app has no native context menu for
        // this page, so the card *is* the menu — a right-click here must not
        // paint WebView2's own.
        onContextMenu={(event) => event.preventDefault()}
        className="[&_:focus-visible]:outline-foreground h-full w-full [&_:focus-visible]:outline-2 [&_:focus-visible]:-outline-offset-2"
      >
        <div
          className={cn(
            "flex h-full w-full",
            panel && side === "left" && "flex-row-reverse",
            vertical === "up" ? "items-end" : "items-start"
          )}
          // The window is a rectangle but the cards are not: the empty corner
          // above or below the menu is still part of the window and would
          // swallow clicks, so a click on it closes the menu instead.
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) void appWindow.hide();
          }}
        >
          {/* 6px padding + 2px border + nine 32px rows + the 9px divider, matching
              `menu_height` in tray_popup.rs. */}
          <div className="bg-popover text-popover-foreground border-border flex h-[305px] w-[220px] shrink-0 flex-col overflow-y-auto rounded-md border px-[4px] py-[3px] select-none [&>button]:h-[32px]">
            {notice && (
              <Feedback
                {...notice}
                dismiss={() => setNotice(null)}
                retry={
                  notice.retry
                    ? () => {
                        setNotice(null);
                        notice.retry?.();
                      }
                    : undefined
                }
              />
            )}
            <MenuItem
              icon={SquareArrowOutUpRight}
              label={t("tray.show")}
              onSelect={() => run(() => showWindow("main"))}
            />
            <MenuItem
              icon={Settings}
              label={t("tray.settings")}
              onSelect={() => run(openSettings)}
            />

            <ToggleRow
              icon={Eye}
              label={t("tray.preview")}
              checked={Boolean(agent?.enabled)}
              disabled={busy !== null || agent === null}
              trailing={
                agent ? (
                  <span className="text-popover-foreground min-w-0 shrink truncate text-[10px]">
                    {agent.enabled ? t("tray.previewOn") : t("tray.previewOff")}
                  </span>
                ) : null
              }
              onToggle={togglePreview}
            />

            <MenuItem icon={FolderOpen} label={t("tray.openFile")} onSelect={openFile} />

            <MenuItem
              icon={Boxes}
              label={t("tray.apps")}
              meta={apps ? t("tray.appsCount", { count: visibleAppCount }) : undefined}
              trailing={
                <ChevronDown
                  className={cn(
                    "text-muted-foreground size-3.5 shrink-0 transition-transform",
                    panel === "apps" && (side === "left" ? "rotate-90" : "-rotate-90")
                  )}
                />
              }
              {...flyoutRow("apps")}
            />

            <MenuItem
              icon={Zap}
              label={t("tray.clash")}
              meta={failures.core ? unknown : core ? statusText : undefined}
              trailing={
                <ChevronDown
                  className={cn(
                    "text-muted-foreground size-3.5 shrink-0 transition-transform",
                    panel === "clash" && (side === "left" ? "rotate-90" : "-rotate-90")
                  )}
                />
              }
              {...flyoutRow("clash")}
            />

            <MenuItem
              icon={RadioTower}
              label={t("tray.frp")}
              meta={
                frpSummary
                  ? t("tray.frpPanel.runningCount", {
                      running: frpSummary.running,
                      total: frpSummary.total,
                    })
                  : undefined
              }
              trailing={
                <ChevronDown
                  className={cn(
                    "text-muted-foreground size-3.5 shrink-0 transition-transform",
                    panel === "frp" && (side === "left" ? "rotate-90" : "-rotate-90")
                  )}
                />
              }
              {...flyoutRow("frp")}
            />

            <TaskManagerRow />

            {/* my-1 + h-px — the 9px the Rust-side height arithmetic accounts for. */}
            <div className="bg-border my-[4px] h-px shrink-0" />

            <MenuItem icon={LogOut} label={t("tray.quit")} onSelect={() => run(() => quitApp())} />
          </div>

          {activePanel}
        </div>
      </div>
    </ThemeProvider>
  );
}

/**
 * One row. `h-8` is not cosmetic: the window is sized to these rows from
 * constants rather than measured, so the height has to stay exactly 32px.
 */
function MenuItem({
  icon: Icon,
  label,
  meta,
  trigger,
  expanded,
  pinned,
  controls,
  enter,
  trailing,
  onSelect,
  onMouseEnter,
  onMouseLeave,
}: {
  icon: LucideIcon;
  label: string;
  meta?: string;
  trigger?: (node: HTMLButtonElement | null) => void;
  expanded?: boolean;
  pinned?: boolean;
  controls?: string;
  enter?: () => void;
  trailing?: ReactNode;
  onSelect: (keyboard: boolean) => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}) {
  return (
    <button
      type="button"
      ref={trigger}
      aria-expanded={expanded}
      aria-controls={expanded ? controls : undefined}
      onKeyDown={(event) => {
        if (enter && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
          event.preventDefault();
          enter();
        }
      }}
      onClick={(event) => onSelect(event.detail === 0)}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className="aria-expanded:bg-accent aria-expanded:text-accent-foreground hover:bg-accent hover:text-accent-foreground flex h-8 shrink-0 items-center gap-2 rounded-sm px-2 text-sm"
    >
      <Icon className="text-muted-foreground size-4 shrink-0" />
      <span title={label} className="min-w-0 flex-1 truncate text-left">
        {label}
      </span>
      {pinned && <Pin className="size-3 shrink-0" />}
      {meta && (
        <span title={meta} className="max-w-[45%] truncate text-[11px] tabular-nums">
          {meta}
        </span>
      )}
      {trailing}
    </button>
  );
}

/** A switch-shaped row: the whole row is the hit target, so the pill is inert. */
function ToggleRow({
  icon: Icon,
  label,
  checked,
  disabled,
  trailing,
  onToggle,
}: {
  icon: LucideIcon;
  label: string;
  checked: boolean;
  disabled?: boolean;
  trailing?: ReactNode;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onToggle}
      className="hover:bg-accent hover:text-accent-foreground flex h-8 shrink-0 items-center gap-2 rounded-sm px-2 text-left text-sm disabled:cursor-not-allowed disabled:opacity-50"
    >
      <Icon className="text-muted-foreground size-4 shrink-0" />
      <span title={label} className="min-w-0 flex-1 truncate">
        {label}
      </span>
      {trailing}
      <span
        className={cn(
          "ml-auto flex h-5 w-9 shrink-0 items-center rounded-full border-2 border-transparent shadow-xs transition-colors",
          checked ? "bg-primary" : "bg-input"
        )}
      >
        <span
          className={cn(
            "bg-background block size-4 rounded-full shadow-lg transition-transform",
            checked ? "translate-x-4" : "translate-x-0"
          )}
        />
      </span>
    </button>
  );
}

function ModeSwitch({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (mode: string) => void;
}) {
  const { t } = useAppTranslation();
  return (
    <div
      role="group"
      aria-labelledby="tray-mode"
      className="bg-muted flex shrink-0 items-center gap-0.5 rounded-md p-0.5"
    >
      {["rule", "global", "direct"].map((mode) => (
        <button
          key={mode}
          aria-pressed={value === mode}
          type="button"
          disabled={disabled}
          onClick={() => onChange(mode)}
          className={cn(
            "rounded px-2 py-0.5 text-[11px] transition-colors disabled:cursor-not-allowed",
            value === mode
              ? "bg-background text-foreground font-medium underline underline-offset-2 shadow-sm"
              : "text-foreground hover:bg-accent hover:text-accent-foreground"
          )}
        >
          {t(`clash.runtime.modes.${mode}`)}
        </button>
      ))}
    </div>
  );
}

function ProfileChip({
  profile,
  busy,
  disabled,
  onSelect,
}: {
  profile: ClashProfile;
  busy: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={profile.active}
      disabled={disabled || profile.active}
      onClick={onSelect}
      title={profile.name}
      className={cn(
        "flex h-5 max-w-[8rem] shrink-0 items-center gap-1 rounded border px-1.5 text-[11px] transition-colors",
        profile.active
          ? "border-primary/60 bg-primary/10 text-foreground"
          : "text-muted-foreground hover:text-foreground hover:border-primary/40",
        "disabled:cursor-default"
      )}
    >
      {busy ? (
        <Loader2 className="size-3 shrink-0 animate-spin" />
      ) : profile.active ? (
        <Check className="text-primary size-3 shrink-0" />
      ) : null}
      <span className="truncate">{profile.name}</span>
    </button>
  );
}

function GroupRow({ group, onOpen }: { group: ClashProxyGroup; onOpen: () => void }) {
  const { t } = useAppTranslation();
  return (
    <button
      type="button"
      data-drill={group.name}
      onClick={onOpen}
      className="hover:bg-accent hover:text-accent-foreground flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-sm"
    >
      <span className="min-w-0 flex-1 truncate">{group.name}</span>
      <span className="text-muted-foreground max-w-[45%] truncate text-[11px]">
        {group.now || t("clash.proxy.automatic")}
      </span>
      <ChevronRight className="text-muted-foreground size-3.5 shrink-0" />
    </button>
  );
}

/**
 * A bare up/down speed trace. No axes or hover: at 36px tall the shape is the
 * whole story, and the exact numbers sit right above it.
 */
function TrafficSparkline({ points }: { points: TrafficPoint[] }) {
  const width = 320;
  const height = 36;
  const ceiling = niceCeiling(
    points.reduce((max, point) => Math.max(max, point.up, point.down), 0)
  );
  const x = (index: number) => (points.length <= 1 ? 0 : (index / (points.length - 1)) * width);
  const y = (value: number) => height - (value / ceiling) * height;
  const trace = (key: "up" | "down") =>
    points
      .map(
        (point, index) =>
          `${index === 0 ? "M" : "L"} ${x(index).toFixed(1)} ${y(point[key]).toFixed(1)}`
      )
      .join(" ");

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="mt-1 h-9 w-full"
      aria-hidden
    >
      {[
        { key: "down" as const, color: "#0ea5e9" },
        { key: "up" as const, color: "#10b981" },
      ].map((line) => (
        <path
          key={line.key}
          d={trace(line.key)}
          fill="none"
          stroke={line.color}
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
}

function MemberRow({
  member,
  active,
  selectable,
  busy,
  nested,
  onSelect,
  onDrill,
}: {
  member: ClashProxyNode;
  active: boolean;
  selectable: boolean;
  busy: boolean;
  nested: boolean;
  onSelect: () => void;
  onDrill: () => void;
}) {
  const { t } = useAppTranslation();
  return (
    <div className={cn("flex h-8 w-full items-center rounded-sm", active && "bg-primary/10")}>
      <button
        type="button"
        aria-current={active}
        disabled={!selectable || busy}
        onClick={onSelect}
        title={
          selectable ? t("clash.proxy.select", { name: member.name }) : t("clash.proxy.automatic")
        }
        className="hover:bg-accent hover:text-accent-foreground flex h-8 min-w-0 flex-1 items-center gap-2 rounded-sm px-2 text-left text-sm disabled:cursor-default disabled:hover:bg-transparent"
      >
        {active ? (
          <Check className="text-primary size-3.5 shrink-0" />
        ) : (
          <span className="size-3.5 shrink-0" />
        )}
        <span className="min-w-0 flex-1 truncate">{member.name}</span>
        <span className={cn("shrink-0 font-mono text-[11px] tabular-nums", toneClass(member))}>
          {!member.alive
            ? t("clash.proxy.dead")
            : member.delay === null
              ? "—"
              : `${member.delay} ms`}
        </span>
      </button>
      {nested && (
        <Button
          variant="ghost"
          size="icon-xs"
          data-drill={member.name}
          onClick={onDrill}
          title={t("tray.openGroup", { name: member.name })}
          aria-label={t("tray.openGroup", { name: member.name })}
          className="mr-1"
        >
          <ChevronRight className="size-3.5" />
        </Button>
      )}
    </div>
  );
}
