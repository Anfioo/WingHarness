import { afterEach, expect, it, vi } from "vitest";
import type { AgentShellSession } from "@/commands/services/servers/types";
import { dispatchAgentMessage, useServerAgentShells } from "@/hooks/use-server-agent-shells";

const { listen, list, cleanup } = vi.hoisted(() => ({
  listen: vi.fn(),
  list: vi.fn<() => Promise<AgentShellSession[]>>(),
  cleanup: new Set<() => void>(),
}));

// A single mount is enough to exercise the real asynchronous subscription callbacks.
vi.mock("react", () => ({
  useCallback: (fn: unknown) => fn,
  useRef: (current: unknown) => ({ current }),
  useState: (value: unknown) => [value, vi.fn()],
  useEffect: (effect: () => void | (() => void)) => {
    const close = effect();
    if (close) cleanup.add(close);
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen }));
vi.mock("@/commands/services/servers", () => ({ serverAgentShellList: list }));
vi.mock("@/lib/servers/windows", () => ({ SERVER_WINDOW_LABEL: "server-manager" }));

function unmount() {
  cleanup.forEach((close) => close());
  cleanup.clear();
}

afterEach(() => {
  unmount();
  vi.clearAllMocks();
});

function useTestShell() {
  const handlers = { initialized: vi.fn(), output: vi.fn(), exit: vi.fn(), update: vi.fn() };
  const shell = useServerAgentShells("p", handlers);
  return { ...shell, ...handlers };
}

it("keeps private state ahead of a stale snapshot and preserves a late exit reason", async () => {
  const stop = vi.fn();
  listen.mockResolvedValue(stop);
  const session = { sessionId: "s", profileId: "p", takeover: false } as AgentShellSession;
  list.mockResolvedValue([session]);
  const shell = useTestShell();
  const payload = { sessionId: "s", data: "YQ==" };
  dispatchAgentMessage({ kind: "state", payload: { ...session, profileId: "other" } });
  dispatchAgentMessage({ kind: "output", payload });
  expect(shell.output).not.toHaveBeenCalled();
  dispatchAgentMessage({ kind: "state", payload: { ...session, takeover: true } });
  dispatchAgentMessage({ kind: "output", payload });
  expect(shell.output).toHaveBeenCalledWith(payload);
  await vi.waitFor(() => expect(shell.initialized).toHaveBeenCalledWith(true));
  expect(shell.sessions.current.get("s")?.takeover).toBe(true);
  expect(listen.mock.calls.map(([name]) => name)).toEqual(["server:output", "server:exit"]);
  dispatchAgentMessage({ kind: "session", payload: { action: "closed", session } });
  dispatchAgentMessage({ kind: "exit", payload: { sessionId: "s", reason: "ended" } });
  expect(shell.exit).toHaveBeenLastCalledWith("s", "ended");
  dispatchAgentMessage({ kind: "state", payload: session });
  expect(shell.sessions.current.size).toBe(0);
  unmount();
  expect(stop).toHaveBeenCalledTimes(2);
  dispatchAgentMessage({ kind: "state", payload: session });
  expect(shell.update).toHaveBeenCalledTimes(1);
});

it("releases late listeners without starting a snapshot after unmount", async () => {
  const stop = vi.fn();
  listen.mockResolvedValue(stop);
  const shell = useTestShell();
  unmount();
  await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(2));
  expect(list).not.toHaveBeenCalled();
  expect(shell.initialized).not.toHaveBeenCalled();
});
