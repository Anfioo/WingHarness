import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import { listen } from "@tauri-apps/api/event";
import { termKill } from "@/commands";
import i18n from "@/i18n";

export interface TerminalSession {
  /** Correlates the session with its backend output/exit events. */
  requestId: string;
  terminal: Terminal;
  fit: FitAddon;
  container: HTMLDivElement;
  termId: number | null;
  /** Output that arrived before `termCreate` returned the PTY id. */
  pending: string[];
  /** Whether `spawnShell` has been started for this session. */
  started: boolean;
  killed: boolean;
  exited: boolean;
}

export const sessions = new Map<string, TerminalSession>();

interface TermOutputPayload {
  requestId: string;
  data: string;
}

interface TermExitPayload {
  requestId: string;
}

function sessionForRequest(requestId: string): TerminalSession | undefined {
  for (const session of sessions.values()) {
    if (session.requestId === requestId) return session;
  }
  return undefined;
}

let eventsReady: Promise<void> | null = null;

/**
 * Listen for terminal output before any shell is spawned. Output carries the
 * frontend-generated request id, so the listeners can be registered ahead of
 * `termCreate` and a fast shell's first prompt is not lost to the attach race.
 */
export function ensureTerminalEvents(): Promise<void> {
  if (eventsReady) return eventsReady;
  eventsReady = Promise.all([
    listen<TermOutputPayload>("git-term-output", (event) => {
      const session = sessionForRequest(event.payload.requestId);
      if (!session || session.killed) return;
      if (session.termId === null) session.pending.push(event.payload.data);
      else session.terminal.write(event.payload.data);
    }),
    listen<TermExitPayload>("git-term-exit", (event) => {
      const session = sessionForRequest(event.payload.requestId);
      if (!session || session.killed || session.exited) return;
      session.exited = true;
      session.terminal.writeln(`\r\n[${i18n.t("gitRepo.shell.terminal.exited")}]`);
    }),
  ])
    .then(() => undefined)
    .catch((error: unknown) => {
      eventsReady = null;
      throw error;
    });
  return eventsReady;
}

export function killTerminalSession(path: string): void {
  const session = sessions.get(path);
  if (!session) return;
  sessions.delete(path);
  session.killed = true;
  if (session.termId !== null) void termKill(session.termId);
  session.terminal.dispose();
  session.container.remove();
}
