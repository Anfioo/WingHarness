import { useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { toast } from "sonner";
import { TitleBar } from "@/components/title-bar";
import { ProfileEditor } from "@/components/terminal/profile-editor";
import { ProfileIcon } from "@/components/terminal/profile-icon";
import { profileTabLabel } from "@/lib/terminal/profiles";
import { ProfilePreview } from "@/components/terminal/profile-preview";
import { Skeleton } from "@/components/ui/skeleton";
import { WindowFrame } from "@/components/window-frame";
import {
  TERMINAL_SETTINGS_CHANGED_EVENT,
  terminalGetSettings,
  terminalSaveProfile,
  type TerminalProfile,
  type TerminalSettings,
} from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { profileIdFromSearch, TERMINAL_PROFILE_FOCUS_EVENT } from "@/lib/terminal/profile-window";

/** Delay before an edit is written to disk. */
const SAVE_DEBOUNCE_MS = 400;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The standalone profile editor opened from Settings → Terminal: a live
 * terminal preview on top and the profile form below. Edits save through
 * `terminal_save_profile`, which replaces only this profile so an appearance
 * edit made in the Settings window at the same time is not overwritten.
 */
export default function TerminalProfileWindow() {
  const { t } = useAppTranslation();
  const [profileId, setProfileId] = useState(() => profileIdFromSearch(window.location.search));
  const [settings, setSettings] = useState<TerminalSettings | null>(null);
  const [profile, setProfile] = useState<TerminalProfile | null>(null);
  const [loading, setLoading] = useState(true);

  const profileRef = useRef<TerminalProfile | null>(null);
  const pendingSave = useRef<TerminalProfile | null>(null);
  const saveTimer = useRef<number | null>(null);

  const cancelTimer = () => {
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
  };

  const save = (value: TerminalProfile) => {
    void terminalSaveProfile(value)
      .then((saved) => {
        setSettings(saved);
        // A newer edit arrived, or the window moved on to another profile.
        if (pendingSave.current !== null || profileRef.current?.id !== value.id) return;
        const found = saved.profiles.find((item) => item.id === value.id) ?? null;
        profileRef.current = found;
        setProfile(found);
      })
      .catch((error: unknown) => {
        console.error("Failed to save the terminal profile:", error);
        toast.error(t("settings.terminal.profileSaveFailed", { error: errorText(error) }));
        if (profileRef.current?.id !== value.id) return;
        void terminalGetSettings()
          .then((loaded) => {
            setSettings(loaded);
            if (profileRef.current?.id !== value.id) return;
            const found = loaded.profiles.find((item) => item.id === value.id) ?? null;
            profileRef.current = found;
            setProfile(found);
          })
          .catch(() => {});
      });
  };

  const flushPending = () => {
    cancelTimer();
    const pending = pendingSave.current;
    pendingSave.current = null;
    if (pending) save(pending);
  };

  const update = (patch: Partial<TerminalProfile>, debounced = true) => {
    const current = profileRef.current;
    if (!current) return;
    const next = { ...current, ...patch };
    profileRef.current = next;
    setProfile(next);
    if (debounced) {
      pendingSave.current = next;
      cancelTimer();
      saveTimer.current = window.setTimeout(() => {
        saveTimer.current = null;
        const pending = pendingSave.current;
        pendingSave.current = null;
        if (pending) save(pending);
      }, SAVE_DEBOUNCE_MS);
    } else {
      pendingSave.current = null;
      cancelTimer();
      save(next);
    }
  };

  // Load on mount and whenever the focused profile id changes; stay in sync
  // with saves from the Settings window (for example deleting this profile).
  useEffect(() => {
    let disposed = false;
    let unlistenChanged: UnlistenFn | undefined;
    let unlistenFocus: UnlistenFn | undefined;
    setLoading(true);

    void terminalGetSettings()
      .then((loaded) => {
        if (disposed) return;
        setSettings(loaded);
        const found = loaded.profiles.find((item) => item.id === profileId) ?? null;
        profileRef.current = found;
        setProfile(found);
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (disposed) return;
        console.error("Failed to load the terminal settings:", error);
        setLoading(false);
      });

    void listen(TERMINAL_SETTINGS_CHANGED_EVENT, () => {
      void terminalGetSettings()
        .then((loaded) => {
          if (disposed) return;
          setSettings(loaded);
          // Keep the local edit until its own debounced save has gone out.
          if (pendingSave.current !== null) return;
          const found = loaded.profiles.find((item) => item.id === profileId) ?? null;
          profileRef.current = found;
          setProfile(found);
        })
        .catch(() => {});
    }).then((stop) => {
      if (disposed) stop();
      else unlistenChanged = stop;
    });

    void listen<string>(TERMINAL_PROFILE_FOCUS_EVENT, (event) => {
      if (disposed || !event.payload || event.payload === profileId) return;
      flushPending();
      setProfileId(event.payload);
    }).then((stop) => {
      if (disposed) stop();
      else unlistenFocus = stop;
    });

    return () => {
      disposed = true;
      unlistenChanged?.();
      unlistenFocus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileId]);

  // Flush a debounced edit when the window closes.
  useEffect(() => {
    return () => {
      if (saveTimer.current !== null) {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      const pending = pendingSave.current;
      pendingSave.current = null;
      if (pending) void terminalSaveProfile(pending).catch(() => {});
    };
  }, []);

  const title = profile?.name.trim()
    ? `${t("settings.terminal.profileEditTitle")} · ${profile.name.trim()}`
    : t("settings.terminal.profileEditTitle");

  return (
    <WindowFrame
      titleBar={<TitleBar title={title} showPin showMaximize />}
      contentClassName="flex flex-1 flex-col overflow-hidden"
    >
      {loading ? (
        <div className="space-y-3 p-4">
          <Skeleton className="h-52 w-full" />
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : profile && settings ? (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-4">
          <section className="shrink-0 space-y-1.5">
            <div className="flex min-w-0 items-center gap-3">
              <h2 className="text-muted-foreground shrink-0 text-xs font-semibold tracking-wide uppercase">
                {t("settings.terminal.profilePreview")}
              </h2>
              <span className="bg-accent text-accent-foreground flex min-w-0 items-center gap-1.5 rounded px-2 py-1 text-xs">
                <ProfileIcon profile={profile} />
                <span className="max-w-40 truncate">
                  {profileTabLabel(profile, t("localTerminal.defaultShell"))}
                </span>
              </span>
            </div>
            <div className="h-52 overflow-hidden rounded-md border">
              <ProfilePreview profile={profile} prefs={settings.appearance} />
            </div>
          </section>
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            <ProfileEditor profile={profile} onUpdate={update} />
          </div>
        </div>
      ) : (
        <p className="text-muted-foreground flex flex-1 items-center justify-center p-6 text-sm">
          {t("settings.terminal.profileNotFound")}
        </p>
      )}
    </WindowFrame>
  );
}
