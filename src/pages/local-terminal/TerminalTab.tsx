import { useCallback, useEffect, useRef } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { localShellKill, localShellResize, localShellStart, localShellWrite } from "@/commands";
import type { TerminalAppearancePrefs, TerminalProfile } from "@/commands";
import { base64ToBytes } from "@/commands/services/servers";
import {
  useTerminalTheme,
  XtermHost,
  type TerminalSize,
  type XtermHostHandle,
} from "@/components/terminal/xterm-host";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { errorText } from "@/lib/servers/format";
import { resolveTerminalAppearance } from "@/lib/terminal/profiles";
import { schemeTheme } from "@/lib/terminal/schemes";

type OutputPayload = { sessionId: string; data: string };
type ExitPayload = { sessionId: string; code: number | null };

export type TerminalStatus = "starting" | "ready" | "failed" | "exited";

export type TerminalStatusEvent = {
  status: TerminalStatus;
  detail: string | null;
  exitCode?: number | null;
};

type Props = {
  sessionId: string; // stable per tab; used as React key
  active: boolean;
  profile: TerminalProfile | null;
  prefs: TerminalAppearancePrefs;
  /** Bumped by the page to restart a failed shell in the same tab. */
  attempt?: number;
  onStatus?: (event: TerminalStatusEvent) => void;
};

/**
 * One local shell tab. The terminal surface lives in `xterm-host`; this keeps
 * the PTY lifecycle, the output/exit events, the status report and the
 * auto-wrap preference.
 */
export function TerminalTab({ sessionId, active, profile, prefs, attempt = 0, onStatus }: Props) {
  const { t } = useAppTranslation();
  const handleRef = useRef<XtermHostHandle | null>(null);
  const ptyIdRef = useRef<string | null>(null);
  // Bumped on every (re)attach so a shell started by a superseded generation
  // is killed instead of adopted. Also covers StrictMode's double mount.
  const bootRef = useRef(0);
  const appTheme = useTerminalTheme();
  const theme = (profile?.colorScheme ? schemeTheme(profile.colorScheme) : null) ?? appTheme;
  const appearance = resolveTerminalAppearance(prefs, profile);

  const onStatusRef = useRef(onStatus);
  const tRef = useRef(t);
  const autoWrapRef = useRef(prefs.autoWrap);
  // Latest profile for launch options; reading it through a ref keeps a
  // profile change from rebuilding the start callback and restarting the shell.
  const profileRef = useRef(profile);
  useEffect(() => {
    onStatusRef.current = onStatus;
  }, [onStatus]);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  const startShell = useCallback(async (generation: number, cols: number, rows: number) => {
    onStatusRef.current?.({ status: "starting", detail: null });
    try {
      const current = profileRef.current;
      const options = current
        ? {
            commandLine: current.commandLine.trim() || undefined,
            cwd: current.startingDirectory.trim() || undefined,
          }
        : undefined;
      const id = options
        ? await localShellStart(cols, rows, options)
        : await localShellStart(cols, rows);
      if (generation !== bootRef.current) {
        void localShellKill(id);
        return;
      }
      ptyIdRef.current = id;
      onStatusRef.current?.({ status: "ready", detail: null });
      // Apply auto-wrap on the shell side (DECAWM).
      if (autoWrapRef.current) void localShellWrite(id, "\x1b[?7h");
    } catch (failure) {
      if (generation !== bootRef.current) return;
      ptyIdRef.current = null;
      onStatusRef.current?.({ status: "failed", detail: errorText(failure) });
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlistenOutput: UnlistenFn | undefined;
    let unlistenExit: UnlistenFn | undefined;

    void listen<OutputPayload>("local-shell-output", (event) => {
      if (event.payload.sessionId !== ptyIdRef.current) return;
      handleRef.current?.write(base64ToBytes(event.payload.data));
    }).then((fn) => {
      if (disposed) fn();
      else unlistenOutput = fn;
    });

    void listen<ExitPayload>("local-shell-exit", (event) => {
      if (event.payload.sessionId !== ptyIdRef.current) return;
      ptyIdRef.current = null;
      const code = event.payload.code;
      const notice =
        code === null
          ? tRef.current("localTerminal.exited")
          : tRef.current("localTerminal.exitedWithCode", { code });
      handleRef.current?.write(`\r\n[${notice}]\r\n`);
      onStatusRef.current?.({ status: "exited", detail: notice, exitCode: code });
    }).then((fn) => {
      if (disposed) fn();
      else unlistenExit = fn;
    });

    return () => {
      disposed = true;
      bootRef.current += 1;
      unlistenOutput?.();
      unlistenExit?.();
      if (ptyIdRef.current) {
        void localShellKill(ptyIdRef.current);
        ptyIdRef.current = null;
      }
    };
  }, [sessionId]);

  useEffect(() => {
    autoWrapRef.current = prefs.autoWrap;
    if (!ptyIdRef.current) return;
    void localShellWrite(ptyIdRef.current, prefs.autoWrap ? "\x1b[?7h" : "\x1b[?7l");
  }, [prefs.autoWrap]);

  // Retry restarts the shell in the same mounted terminal so scrollback and
  // measurement survive.
  useEffect(() => {
    if (!attempt) return;
    const handle = handleRef.current;
    if (!handle) return;
    const generation = (bootRef.current += 1);
    if (ptyIdRef.current) {
      void localShellKill(ptyIdRef.current);
      ptyIdRef.current = null;
    }
    void startShell(generation, handle.term.cols, handle.term.rows);
  }, [attempt, startShell]);

  const attach = (handle: XtermHostHandle | null) => {
    handleRef.current = handle;
    if (!handle) return;
    const generation = (bootRef.current += 1);
    if (ptyIdRef.current) {
      void localShellKill(ptyIdRef.current);
      ptyIdRef.current = null;
    }
    void startShell(generation, handle.term.cols, handle.term.rows);
  };

  const handleData = (data: string) => {
    if (ptyIdRef.current) void localShellWrite(ptyIdRef.current, data);
  };

  const handleResize = ({ cols, rows }: TerminalSize) => {
    if (ptyIdRef.current) void localShellResize(ptyIdRef.current, cols, rows);
  };

  return (
    <XtermHost
      theme={theme}
      fontFamily={appearance.fontFamily}
      fallbackFontFamily={appearance.fallbackFontFamily}
      fontSize={appearance.fontSize}
      lineHeight={appearance.lineHeight}
      columnWidth={appearance.columnWidth}
      fontWeight={appearance.fontWeight}
      fontWeightBold={appearance.fontWeightBold}
      tabStopWidth={prefs.tabStopWidth}
      highlightCurrentLine={prefs.highlightCurrentLine}
      active={active}
      autoFocus
      focusOnActivate={false}
      expose={attach}
      onData={handleData}
      onResize={handleResize}
    />
  );
}
