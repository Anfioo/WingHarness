import { useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { ClipboardPaste, Copy, Eraser, TextSelect, X } from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { ImageAddon } from "@xterm/addon-image";
import "@xterm/xterm/css/xterm.css";
import {
  TERMINAL_SETTINGS_CHANGED_EVENT,
  termCreate,
  termKill,
  termResize,
  termWrite,
  terminalGetSettings,
  type TerminalAppearancePrefs,
} from "@/commands";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Hint } from "@/features/git/diff/diff-ui";
import { useRepo } from "@/features/git/repository-store";
import { terminalFontStack } from "@/lib/fonts/stack";
import { useUi } from "@/features/git/ui-store";
import { useAppTranslation } from "@/hooks/use-app-translation";
import i18n from "@/i18n";
import { DEFAULT_TERMINAL_APPEARANCE, loadTerminalSettingsOnce } from "@/lib/terminal/settings";
import { terminalThemeFromTokens } from "@/lib/terminal/theme";
import { altArrowSequence } from "./keys";
import {
  ensureTerminalEvents,
  killTerminalSession,
  sessions,
  type TerminalSession,
} from "./sessions";

const TERMINAL_FONT_SIZE = 12;

function newRequestId(): string {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function letterSpacingFor(appearance: TerminalAppearancePrefs): number {
  return Math.round((appearance.columnWidth - 1) * TERMINAL_FONT_SIZE * 0.6 * 10) / 10;
}

function newSession(appearance: TerminalAppearancePrefs): TerminalSession {
  const container = document.createElement("div");
  container.style.width = "100%";
  container.style.height = "100%";
  const terminal = new Terminal({
    // The image addon answers the terminal capability probes programs like
    // yazi send through the internal parser APIs.
    allowProposedApi: true,
    fontFamily: terminalFontStack(appearance.fontFamily, appearance.fallbackFontFamily),
    fontSize: TERMINAL_FONT_SIZE,
    lineHeight: Math.max(1, appearance.lineHeight),
    letterSpacing: letterSpacingFor(appearance),
    fontWeight: appearance.fontWeight,
    fontWeightBold: appearance.fontWeightBold,
    cursorBlink: true,
    scrollback: 5000,
    theme: terminalThemeFromTokens(),
  });
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  // Inline images (Sixel, iTerm2 and Kitty graphics), as yazi, chafa or
  // imgcat print them.
  terminal.loadAddon(new ImageAddon({ sixelSupport: true, iipSupport: true, kittySupport: true }));
  return {
    requestId: newRequestId(),
    terminal,
    fit,
    container,
    termId: null,
    pending: [],
    started: false,
    killed: false,
    exited: false,
  };
}

function altArrowHandler(send: (data: string) => void): (event: KeyboardEvent) => boolean {
  return (event) => {
    const sequence = altArrowSequence(event);
    if (sequence === null) return true;
    send(sequence);
    return false;
  };
}

function spawnShell(session: TerminalSession, repoPath: string): void {
  const { terminal } = session;
  void (async () => {
    try {
      // Register the output/exit listeners before the shell exists so the
      // first prompt is never emitted into the void.
      await ensureTerminalEvents();
      const id = await termCreate(repoPath, terminal.cols, terminal.rows, session.requestId);
      if (session.killed) {
        void termKill(id);
        return;
      }
      session.termId = id;
      for (const data of session.pending.splice(0)) terminal.write(data);
      const send = (data: string) => void termWrite(id, data);
      terminal.onData(send);
      terminal.attachCustomKeyEventHandler(altArrowHandler(send));
      terminal.onResize(({ cols, rows }) => void termResize(id, cols, rows));
      // Catch the PTY up if the panel was resized while it was being created.
      session.fit.fit();
      void termResize(id, terminal.cols, terminal.rows);
    } catch (error) {
      if (session.killed) return;
      session.exited = true;
      const message = (error as { message?: string }).message ?? String(error);
      terminal.writeln(`\r\n[${i18n.t("gitRepo.shell.terminal.startFailed", { error: message })}]`);
    }
  })();
}

export function TerminalPanel() {
  const { t } = useAppTranslation();
  const repoPath = useRepo((s) => s.repo?.path ?? null);
  const toggleTerminal = useUi((s) => s.toggleTerminal);
  const [appearance, setAppearance] = useState<TerminalAppearancePrefs>(
    DEFAULT_TERMINAL_APPEARANCE
  );
  const hostRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; hasSelection: boolean } | null>(null);

  const current = () => (repoPath ? sessions.get(repoPath) : undefined);
  const copySelection = () => {
    const text = current()?.terminal.getSelection() ?? "";
    if (text) void navigator.clipboard.writeText(text);
  };
  const paste = async () => {
    const session = current();
    if (!session) return;
    try {
      const text = await navigator.clipboard.readText();
      if (text) session.terminal.paste(text);
    } finally {
      session.terminal.focus();
    }
  };
  const selectAll = () => current()?.terminal.selectAll();
  const clear = () => {
    const session = current();
    if (!session) return;
    session.terminal.clear();
    session.terminal.focus();
  };

  useEffect(() => {
    const apply = () => {
      const next = terminalThemeFromTokens();
      for (const session of sessions.values()) session.terminal.options.theme = next;
    };
    const observer = new MutationObserver(apply);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  // The global terminal appearance is shared with the terminal and SSH pages;
  // the settings window broadcasts a change event after saving.
  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    void loadTerminalSettingsOnce()
      .then((settings) => {
        if (!disposed) setAppearance(settings.appearance);
      })
      .catch(() => {});
    void listen(TERMINAL_SETTINGS_CHANGED_EVENT, () => {
      void terminalGetSettings()
        .then((settings) => {
          if (!disposed) setAppearance(settings.appearance);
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

  useEffect(() => {
    const family = terminalFontStack(appearance.fontFamily, appearance.fallbackFontFamily);
    for (const session of sessions.values()) {
      session.terminal.options.fontFamily = family;
      session.terminal.options.fontSize = TERMINAL_FONT_SIZE;
      session.terminal.options.lineHeight = Math.max(1, appearance.lineHeight);
      session.terminal.options.letterSpacing = letterSpacingFor(appearance);
      session.terminal.options.fontWeight = appearance.fontWeight;
      session.terminal.options.fontWeightBold = appearance.fontWeightBold;
    }
    if (repoPath) sessions.get(repoPath)?.fit.fit();
  }, [appearance, repoPath]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !repoPath) return;

    let session = sessions.get(repoPath);
    if (session?.exited) {
      killTerminalSession(repoPath);
      session = undefined;
    }
    const fresh = !session;
    if (!session) {
      session = newSession(appearance);
      sessions.set(repoPath, session);
    }
    const attached = session;
    host.appendChild(attached.container);
    if (fresh) attached.terminal.open(attached.container);
    attached.terminal.options.theme = terminalThemeFromTokens();

    // A newly added panel can still be laid out after this effect runs. Fitting
    // a zero-height host would size the terminal, and its PTY, to one row, so
    // wait for a real size before starting the shell and refit on every resize.
    const fitToHost = () => {
      if (host.clientWidth === 0 || host.clientHeight === 0) return false;
      attached.fit.fit();
      return true;
    };
    const ready = () => {
      if (!fitToHost() || attached.started) return;
      attached.started = true;
      spawnShell(attached, repoPath);
    };
    ready();
    attached.terminal.focus();

    const observer = new ResizeObserver(ready);
    observer.observe(host);

    return () => {
      observer.disconnect();
      attached.container.remove();
    };
  }, [repoPath, appearance]);

  return (
    <div className="bg-card flex h-full flex-col">
      <div className="border-border flex h-7 shrink-0 items-center border-b px-3">
        <span className="text-muted-foreground text-[10px] font-semibold tracking-wide uppercase">
          {t("gitRepo.shell.terminal.title")}
        </span>
        <span className="text-muted-foreground ml-2 min-w-0 flex-1 truncate font-mono text-[10px]">
          {repoPath}
        </span>
        <Hint label={t("gitRepo.shell.terminal.close")}>
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto shrink-0"
            aria-label={t("gitRepo.shell.terminal.close")}
            onClick={toggleTerminal}
          >
            <X className="size-3" />
          </Button>
        </Hint>
      </div>
      <div
        ref={hostRef}
        className="min-h-0 flex-1 overflow-hidden"
        onContextMenu={(event) => {
          event.preventDefault();
          setMenu({
            x: event.clientX,
            y: event.clientY,
            hasSelection: current()?.terminal.hasSelection() ?? false,
          });
        }}
      />
      {menu && (
        <DropdownMenu open onOpenChange={(open) => !open && setMenu(null)}>
          <DropdownMenuTrigger asChild>
            <span style={{ position: "fixed", left: menu.x, top: menu.y }} />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            side="bottom"
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            <DropdownMenuItem disabled={!menu.hasSelection} onSelect={copySelection}>
              <Copy /> {t("gitRepo.shell.terminal.copy")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void paste()}>
              <ClipboardPaste /> {t("gitRepo.shell.terminal.paste")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={selectAll}>
              <TextSelect /> {t("gitRepo.shell.terminal.selectAll")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={clear}>
              <Eraser /> {t("gitRepo.shell.terminal.clear")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
