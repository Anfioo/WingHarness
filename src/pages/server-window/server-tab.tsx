import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  FolderTree,
  Globe,
  RefreshCw,
  SquareTerminal,
  Unplug,
} from "lucide-react";
import {
  serverErrorCode,
  type AgentTarget,
  type ConnectionState,
  type ServerProfile,
} from "@/commands/services/servers/types";
import {
  TERMINAL_SETTINGS_CHANGED_EVENT,
  terminalGetSettings,
  type TerminalAppearancePrefs,
} from "@/commands";
import { HostKeyDialog, type HostKeyRequest } from "@/components/servers/host-key-dialog";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { errorText, formatEndpoint, serverErrorCodeKey } from "@/lib/servers/format";
import { DEFAULT_TERMINAL_APPEARANCE, loadTerminalSettingsOnce } from "@/lib/terminal/settings";
import { cn } from "@/lib/utils";
import { SshTab, type SshTabHandle } from "./ssh-tab";
import SftpTab from "./sftp-tab";
import { MetricsTab } from "./metrics-tab";
import BrowserTab from "./browser-tab";
import ForwardTab from "./forward-tab";

const STATE_DOT: Record<ConnectionState, string> = {
  idle: "bg-muted-foreground/50",
  connecting: "bg-amber-500 animate-pulse",
  ready: "bg-emerald-500",
  failed: "bg-red-600 dark:bg-red-400",
};

const STATE_TEXT: Record<ConnectionState, string> = {
  idle: "text-muted-foreground",
  connecting: "text-amber-600 dark:text-amber-400",
  ready: "text-emerald-600 dark:text-emerald-400",
  failed: "text-red-600 dark:text-red-400",
};

export type ServerTabProps = {
  profile: ServerProfile;
  agentTarget?: AgentTarget;
  /** This server's top-level tab is the visible one. */
  active: boolean;
  onStateChange?: (profileId: string, state: ConnectionState) => void;
};

/**
 * One server: the connection header, and the terminal / XFTP / metrics /
 * browser / port-forwarding views.
 *
 * The terminal stays mounted for as long as the server tab lives (hidden when
 * another view is shown) so xterm keeps its scrollback. XFTP, metrics, the
 * browser and the forwarding view are mounted on first use only, so opening a
 * server costs one shell connection and nothing else.
 */
export function ServerTab({ profile, active, agentTarget, onStateChange }: ServerTabProps) {
  const { t } = useAppTranslation();

  const [view, setView] = useState<"terminal" | "sftp" | "metrics" | "browser" | "forwards">(
    "terminal"
  );
  const [sftpMounted, setSftpMounted] = useState(false);
  const [metricsMounted, setMetricsMounted] = useState(false);
  const [browserMounted, setBrowserMounted] = useState(false);
  const [forwardsMounted, setForwardsMounted] = useState(false);
  const [browserRequest, setBrowserRequest] = useState<{ id: number; url: string } | null>(null);
  const browserRequestSeq = useRef(0);
  const [state, setState] = useState<ConnectionState>("idle");
  const [error, setError] = useState<unknown>(null);
  const [hostKey, setHostKey] = useState<HostKeyRequest | null>(null);
  const [prefs, setPrefs] = useState<TerminalAppearancePrefs>(DEFAULT_TERMINAL_APPEARANCE);
  const sshRef = useRef<SshTabHandle | null>(null);

  useEffect(() => {
    if (agentTarget) setView("terminal");
  }, [agentTarget]);

  // Settings are edited in the settings window; it broadcasts the change event
  // after saving, which is the cross-window signal to reload them.
  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    void loadTerminalSettingsOnce()
      .then((settings) => {
        if (!disposed) setPrefs(settings.appearance);
      })
      .catch(() => {});
    void listen(TERMINAL_SETTINGS_CHANGED_EVENT, () => {
      void terminalGetSettings()
        .then((settings) => {
          if (!disposed) setPrefs(settings.appearance);
        })
        .catch(() => {});
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const handleState = useCallback(
    (next: ConnectionState) => {
      setState(next);
      if (next === "connecting" || next === "ready") setError(null);
      onStateChange?.(profile.id, next);
    },
    [onStateChange, profile.id]
  );

  const handleHostKey = useCallback(
    (request: HostKeyRequest) => {
      setHostKey({ ...request, host: profile.host, port: profile.port });
    },
    [profile.host, profile.port]
  );

  const describe = (failure: unknown) => {
    const key = serverErrorCodeKey(failure);
    return key ? t(key, { defaultValue: errorText(failure) }) : errorText(failure);
  };

  const openSftp = () => {
    setSftpMounted(true);
    setView("sftp");
  };

  const openMetrics = () => {
    setMetricsMounted(true);
    setView("metrics");
  };

  const openBrowser = useCallback(() => {
    setBrowserMounted(true);
    setView("browser");
  }, []);

  const openForwards = () => {
    setForwardsMounted(true);
    setView("forwards");
  };

  const openInBrowser = useCallback((url: string) => {
    setBrowserMounted(true);
    setView("browser");
    setBrowserRequest({ id: ++browserRequestSeq.current, url });
  }, []);

  const errorCode = error === null ? null : serverErrorCode(error);
  const endpoint = formatEndpoint(profile.host, profile.port, profile.username);
  const portIndex = endpoint.lastIndexOf(":");
  const endpointHead = portIndex > 0 ? endpoint.slice(0, portIndex) : endpoint;
  const endpointPort = portIndex > 0 ? endpoint.slice(portIndex) : "";
  const views: {
    id: "terminal" | "sftp" | "metrics" | "browser" | "forwards";
    label: string;
    icon: ReactNode;
    open: () => void;
  }[] = [
    {
      id: "terminal",
      label: t("servers.window.tab.terminal"),
      icon: <SquareTerminal className="size-3" />,
      open: () => setView("terminal"),
    },
    {
      id: "sftp",
      label: t("servers.window.tab.sftp"),
      icon: <FolderTree className="size-3" />,
      open: openSftp,
    },
    {
      id: "metrics",
      label: t("servers.window.tab.metrics"),
      icon: <Activity className="size-3" />,
      open: openMetrics,
    },
    {
      id: "browser",
      label: t("servers.window.tab.browser"),
      icon: <Globe className="size-3" />,
      open: openBrowser,
    },
    {
      id: "forwards",
      label: t("servers.window.tab.forwards"),
      icon: <ArrowLeftRight className="size-3" />,
      open: openForwards,
    },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="border-border flex min-h-9 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-1.5">
        <div className="flex min-w-0 flex-1 basis-48 items-center gap-2">
          <span
            tabIndex={0}
            title={endpoint}
            aria-label={endpoint}
            className="text-muted-foreground focus-visible:outline-foreground flex min-w-0 flex-1 items-baseline font-mono text-xs focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <span className="min-w-0 truncate">{endpointHead}</span>
            <span className="shrink-0">{endpointPort}</span>
          </span>
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1 text-xs font-medium",
              STATE_TEXT[state]
            )}
          >
            <span className={cn("size-1.5 rounded-full", STATE_DOT[state])} aria-hidden="true" />
            {t(`servers.connection.${state}`)}
          </span>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            disabled={state === "idle" || state === "connecting"}
            onClick={() => void sshRef.current?.disconnectAll()}
          >
            <Unplug />
            {t("servers.window.disconnect", { defaultValue: "Disconnect" })}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => sshRef.current?.reconnectAll()}>
            <RefreshCw />
            {t("servers.window.reconnect")}
          </Button>

          <div className="page-tabs bg-muted ml-1 flex items-center rounded-md p-0.5" role="group">
            {views.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={view === item.id}
                className={cn(
                  "focus-visible:outline-foreground flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2",
                  view === item.id
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                )}
                onClick={item.open}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      {error !== null && (
        <div className="border-border bg-card text-foreground flex shrink-0 items-start gap-2 border-b px-3 py-1.5 text-xs">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          {errorCode && <span className="shrink-0 font-mono">{errorCode}</span>}
          <span className="min-w-0 flex-1 break-words">{describe(error)}</span>
        </div>
      )}

      <div className="min-h-0 flex-1">
        {/* Hidden, not unmounted: xterm cannot restore its buffer after a remount. */}
        <div className={cn("h-full", view !== "terminal" && "hidden")}>
          <SshTab
            profileId={profile.id}
            active={active && view === "terminal"}
            agentTarget={agentTarget}
            onAgentFocus={() => setView("terminal")}
            prefs={prefs}
            onStateChange={handleState}
            onError={(failure) => setError(failure)}
            onHostKeyRequired={handleHostKey}
            expose={(handle) => {
              sshRef.current = handle;
            }}
          />
        </div>

        {sftpMounted && (
          <div className={cn("h-full", view !== "sftp" && "hidden")}>
            <SftpTab profileId={profile.id} active={active && view === "sftp"} />
          </div>
        )}

        {metricsMounted && (
          <div className={cn("h-full", view !== "metrics" && "hidden")}>
            <MetricsTab profileId={profile.id} />
          </div>
        )}

        {browserMounted && (
          <div className={cn("h-full", view !== "browser" && "hidden")}>
            <BrowserTab
              profileId={profile.id}
              connected={state === "ready"}
              visible={active && view === "browser"}
              request={browserRequest}
              onRequestHandled={() => setBrowserRequest(null)}
            />
          </div>
        )}

        {forwardsMounted && (
          <div className={cn("h-full", view !== "forwards" && "hidden")}>
            <ForwardTab
              profileId={profile.id}
              connected={state === "ready"}
              onOpenInBrowser={openInBrowser}
            />
          </div>
        )}
      </div>

      <HostKeyDialog
        request={hostKey}
        onOpenChange={(open) => {
          if (!open) setHostKey(null);
        }}
        onTrusted={(outcome) => sshRef.current?.adoptConnection(outcome)}
        onForgotten={() => setHostKey(null)}
        onFailed={(failure) => setError(failure)}
      />
    </div>
  );
}
