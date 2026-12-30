import { useCallback, useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { AlertTriangle, Info, Loader2, Plus } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { ProfileIcon } from "@/components/terminal/profile-icon";
import { ProfileMenu } from "@/components/terminal/profile-menu";
import { SessionTabStrip } from "@/components/terminal/session-tab-strip";
import { Button } from "@/components/ui/button";
import {
  TERMINAL_SETTINGS_CHANGED_EVENT,
  terminalDefaultIcon,
  terminalGetSettings,
  type TerminalSettings,
} from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { defaultProfile, profileTabLabel } from "@/lib/terminal/profiles";
import { DEFAULT_TERMINAL_APPEARANCE, loadTerminalSettingsOnce } from "@/lib/terminal/settings";
import { cn } from "@/lib/utils";
import { TerminalTab, type TerminalStatus, type TerminalStatusEvent } from "./TerminalTab";

type Tab = {
  id: string;
  /** Display number, assigned once per page; closing a tab never renumbers. */
  seq: number;
  /** Chosen profile, or null for the default shell. */
  profileId: string | null;
  status: TerminalStatus;
  detail: string | null;
  exitCode?: number | null;
  attempt: number;
};

function makeTab(seq: number, id: string, profileId: string | null): Tab {
  return {
    id,
    seq,
    profileId,
    status: "starting",
    detail: null,
    exitCode: undefined,
    attempt: 0,
  };
}

export default function LocalTerminalPage() {
  const { t } = useAppTranslation();
  const seqRef = useRef(2);
  const [tabs, setTabs] = useState<Tab[]>(() => [makeTab(1, `tab-${Date.now()}-1`, null)]);
  const [activeTabId, setActiveTabId] = useState<string | null>(tabs[0]?.id ?? null);
  const [settings, setSettings] = useState<TerminalSettings | null>(null);
  const [defaultIcon, setDefaultIcon] = useState<string | null>(null);

  // The default shell tab uses the Windows Terminal PowerShell icon, matching
  // the ms-appx icons imported from Windows Terminal profiles.
  useEffect(() => {
    let alive = true;
    void terminalDefaultIcon()
      .then((icon) => {
        if (alive && icon) setDefaultIcon(icon);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // Settings are edited in the global settings window; reload when it broadcasts
  // a save. The local page only reads them.
  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    void loadTerminalSettingsOnce()
      .then((loaded) => {
        if (!disposed) setSettings(loaded);
      })
      .catch(() => {});
    void listen(TERMINAL_SETTINGS_CHANGED_EVENT, () => {
      void terminalGetSettings()
        .then((loaded) => {
          if (!disposed) setSettings(loaded);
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

  const closeTab = useCallback((id: string) => {
    setTabs((prev) => {
      const next = prev.filter((tab) => tab.id !== id);
      setActiveTabId((current) => {
        if (current !== id) return current;
        const idx = prev.findIndex((tab) => tab.id === id);
        return next[Math.min(idx, next.length - 1)]?.id ?? null;
      });
      return next;
    });
  }, []);

  const addTabWithProfile = useCallback(
    (profileId: string | null) => {
      const exists =
        profileId !== null &&
        (settings?.profiles.some((profile) => profile.id === profileId) ?? false);
      const seq = seqRef.current++;
      const tab = makeTab(seq, `tab-${Date.now()}-${seq}`, exists ? profileId : null);
      setTabs((prev) => [...prev, tab]);
      setActiveTabId(tab.id);
    },
    [settings]
  );

  const addTabDefault = useCallback(() => {
    addTabWithProfile(defaultProfile(settings)?.id ?? null);
  }, [addTabWithProfile, settings]);

  const updateStatus = useCallback((id: string, event: TerminalStatusEvent) => {
    setTabs((prev) =>
      prev.map((tab) =>
        tab.id === id
          ? {
              ...tab,
              status: event.status,
              detail: event.detail,
              exitCode: event.exitCode !== undefined ? event.exitCode : tab.exitCode,
            }
          : tab
      )
    );
  }, []);

  const retryTab = useCallback((id: string) => {
    setTabs((prev) =>
      prev.map((tab) =>
        tab.id === id
          ? {
              ...tab,
              status: "starting",
              detail: null,
              exitCode: undefined,
              attempt: tab.attempt + 1,
            }
          : tab
      )
    );
  }, []);

  const statusLabel = (status: TerminalStatus): string | undefined => {
    if (status === "starting") return t("localTerminal.status.starting");
    if (status === "failed") return t("localTerminal.status.failed");
    if (status === "exited") return t("localTerminal.status.exited");
    return undefined;
  };

  const statusDetail = (tab: Tab): string => {
    if (tab.status === "starting") return t("localTerminal.starting");
    if (tab.status === "failed") return tab.detail ?? t("localTerminal.startFailed");
    if (tab.status === "exited") {
      if (tab.exitCode === null) return t("localTerminal.exited");
      if (typeof tab.exitCode === "number")
        return t("localTerminal.exitedWithCode", { code: tab.exitCode });
      return tab.detail ?? t("localTerminal.exited");
    }
    return "";
  };

  return (
    <AppShell>
      <section className="border-border bg-card flex h-full min-h-[60vh] flex-1 flex-col overflow-hidden rounded-md border">
        <SessionTabStrip
          items={tabs.map((tab) => {
            const profile = tab.profileId
              ? (settings?.profiles.find((p) => p.id === tab.profileId) ?? null)
              : null;
            return {
              id: tab.id,
              label: profileTabLabel(profile, t("localTerminal.tabLabel", { number: tab.seq })),
              leading: profile?.icon ? (
                <ProfileIcon icon={profile.icon} />
              ) : defaultIcon ? (
                <ProfileIcon icon={defaultIcon} />
              ) : undefined,
              accentColor: profile?.tabColor || undefined,
              closeLabel: t("localTerminal.closeTab", { number: tab.seq }),
              controlsId: `local-terminal-pane-${tab.id}`,
              status: statusLabel(tab.status),
              statusTone: tab.status === "ready" || tab.status === "starting" ? "muted" : "strong",
            };
          })}
          activeId={activeTabId}
          onSelect={setActiveTabId}
          onClose={closeTab}
          onAdd={addTabDefault}
          addLabel={t("localTerminal.newTab")}
          addMenu={<ProfileMenu settings={settings} onSelect={addTabWithProfile} />}
          className="bg-card"
        />

        {/* Terminal panes: all mounted, hidden except active (xterm can't survive re-mount). */}
        <div className="relative min-h-0 flex-1">
          {tabs.map((tab) => {
            const profile = tab.profileId
              ? (settings?.profiles.find((p) => p.id === tab.profileId) ?? null)
              : null;
            return (
              <div
                key={tab.id}
                id={`local-terminal-pane-${tab.id}`}
                className={cn("absolute inset-0 flex flex-col", tab.id !== activeTabId && "hidden")}
              >
                {tab.status !== "ready" && (
                  <div className="border-border bg-card flex shrink-0 items-start gap-2 border-b px-2 py-1 text-xs">
                    {tab.status === "starting" ? (
                      <Loader2
                        className="mt-0.5 size-3.5 shrink-0 animate-spin"
                        aria-hidden="true"
                      />
                    ) : tab.status === "failed" ? (
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span
                      role="status"
                      className="text-foreground min-w-0 flex-1 py-0.5 break-words"
                    >
                      {statusDetail(tab)}
                    </span>
                    {tab.status === "failed" && (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="shrink-0"
                        onClick={() => retryTab(tab.id)}
                      >
                        {t("localTerminal.retry")}
                      </Button>
                    )}
                    {tab.status === "exited" && (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="shrink-0"
                        onClick={addTabDefault}
                      >
                        <Plus />
                        {t("localTerminal.newTabAction")}
                      </Button>
                    )}
                  </div>
                )}
                <div className="min-h-0 flex-1">
                  <TerminalTab
                    sessionId={tab.id}
                    active={tab.id === activeTabId}
                    profile={profile}
                    prefs={settings?.appearance ?? DEFAULT_TERMINAL_APPEARANCE}
                    attempt={tab.attempt}
                    onStatus={(event) => updateStatus(tab.id, event)}
                  />
                </div>
              </div>
            );
          })}

          {tabs.length === 0 ? (
            <div className="text-muted-foreground flex h-full flex-col items-center justify-center gap-3">
              <p className="text-foreground text-sm font-medium">
                {t("localTerminal.empty.title")}
              </p>
              <Button variant="secondary" size="sm" onClick={addTabDefault}>
                <Plus className="size-4" />
                {t("localTerminal.empty.action")}
              </Button>
            </div>
          ) : null}
        </div>
      </section>
    </AppShell>
  );
}
