import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectIcon } from "@/lib/git-core/types";

const mocks = vi.hoisted(() => ({
  store: new Map<string, string>(),
  read: vi.fn(),
  write: vi.fn(),
  detect: vi.fn(),
  emit: vi.fn(),
  listen: vi.fn(),
  eventHandlers: [] as Array<() => void>,
}));

vi.mock("@/commands", () => ({
  gitStoreRead: (key: string) => mocks.read(key),
  gitStoreWrite: (key: string, value: string) => mocks.write(key, value),
  repoDetectIcons: (paths: string[]) => mocks.detect(paths),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: () => void) => {
    mocks.eventHandlers.push(handler);
    return mocks.listen(event, handler);
  },
  emit: (event: string, payload: unknown) => mocks.emit(event, payload),
}));

function icon(src = "data:image/png;base64,iVBORw0KGgo="): ProjectIcon {
  return { type: "image", src, source: "file", label: "public/favicon.png" };
}

function storedCache(entries: Record<string, unknown>, suppressed: string[] = []): string {
  return JSON.stringify({ version: 1, entries, suppressed });
}

beforeEach(() => {
  vi.resetModules();
  vi.restoreAllMocks();
  mocks.store.clear();
  mocks.eventHandlers.length = 0;
  mocks.read.mockReset();
  mocks.write.mockReset();
  mocks.detect.mockReset();
  mocks.emit.mockReset();
  mocks.listen.mockReset();

  mocks.read.mockImplementation(async (key: string) => mocks.store.get(key) ?? null);
  mocks.write.mockImplementation(async (key: string, value: string) => {
    mocks.store.set(key, value);
  });
  mocks.detect.mockResolvedValue({});
  mocks.emit.mockResolvedValue(undefined);
  mocks.listen.mockResolvedValue(() => undefined);
});

describe("use-project-icons persistence", () => {
  it("persists a refreshed icon and reports it as freshly detected", async () => {
    const hook = await import("./use-project-icons");
    mocks.detect.mockResolvedValue({ "/repo": icon() });

    await hook.refreshProjectIcon("/repo");

    const saved = JSON.parse(mocks.store.get("project-icons") ?? "{}");
    expect(saved.version).toBe(1);
    expect(saved.entries["/repo"].icon.src).toBe(icon().src);
    expect(saved.entries["/repo"].savedAt).toEqual(expect.any(Number));
    expect(mocks.emit).toHaveBeenCalledWith("project-icons-changed", {});
    expect(hook.projectIconDetail("/repo")).toMatchObject({
      origin: "fresh",
      suppressed: false,
      loading: false,
      icon: { src: icon().src },
    });
  });

  it("writes suppressed paths and restores them", async () => {
    const hook = await import("./use-project-icons");
    mocks.detect.mockResolvedValue({ "/repo": icon() });
    await hook.refreshProjectIcon("/repo");

    await hook.setProjectIconSuppressed("/repo", true);
    expect(hook.projectIconDetail("/repo").suppressed).toBe(true);
    expect(JSON.parse(mocks.store.get("project-icons") ?? "{}").suppressed).toEqual(["/repo"]);

    await hook.setProjectIconSuppressed("/repo", false);
    expect(hook.projectIconDetail("/repo").suppressed).toBe(false);
    expect(JSON.parse(mocks.store.get("project-icons") ?? "{}").suppressed).toEqual([]);
  });

  it("drops the cached entry when a re-probe returns no icon", async () => {
    const hook = await import("./use-project-icons");
    mocks.store.set(
      "project-icons",
      storedCache({ "/repo": { icon: icon(), savedAt: Date.now() } })
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.detect.mockRejectedValue(new Error("probe failed"));

    await hook.refreshProjectIcon("/repo");

    const saved = JSON.parse(mocks.store.get("project-icons") ?? "{}");
    expect(saved.entries).toEqual({});
    expect(hook.projectIconDetail("/repo")).toMatchObject({ icon: null, origin: "none" });
    expect(errorSpy).toHaveBeenCalled();
  });

  it("merges with entries written by another window instead of overwriting them", async () => {
    const hook = await import("./use-project-icons");
    mocks.detect.mockResolvedValue({ "/repo": icon() });
    await hook.refreshProjectIcon("/repo");

    // Another window appends its own entry to the shared store.
    mocks.store.set(
      "project-icons",
      storedCache({
        "/repo": { icon: icon(), savedAt: Date.now() },
        "/other": { icon: icon(), savedAt: Date.now() },
      })
    );
    await hook.refreshProjectIcon("/repo");

    const saved = JSON.parse(mocks.store.get("project-icons") ?? "{}");
    expect(Object.keys(saved.entries).sort()).toEqual(["/other", "/repo"]);
  });

  it("reloads from a cross-window change event after ignoring its own event", async () => {
    const hook = await import("./use-project-icons");
    mocks.detect.mockResolvedValue({ "/repo": icon() });
    await hook.refreshProjectIcon("/repo");
    expect(mocks.eventHandlers.length).toBeGreaterThan(0);
    const handler = mocks.eventHandlers[0]!;

    // A remote window wrote another path.
    const now = Date.now();
    mocks.store.set(
      "project-icons",
      storedCache({
        "/repo": { icon: icon(), savedAt: now },
        "/remote": { icon: icon(), savedAt: now },
      })
    );
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(now + 1000);
    try {
      handler();
      await Promise.resolve();
      await Promise.resolve();
    } finally {
      nowSpy.mockRestore();
    }

    expect(hook.projectIconDetail("/remote")).toMatchObject({
      origin: "cache",
      icon: { src: icon().src },
    });
  });
});
