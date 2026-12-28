import { useEffect, useMemo, useSyncExternalStore } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { gitStoreRead, gitStoreWrite, repoDetectIcons } from "@/commands";
import type { ProjectIcon } from "@/lib/git-core/types";
import {
  PROJECT_ICON_CACHE_EVENT,
  PROJECT_ICON_CACHE_KEY,
  emptyProjectIconCache,
  isProjectIconCacheEntryFresh,
  isSafeProjectIconSrc,
  mergeProjectIconResults,
  parseProjectIconCache,
  pruneProjectIconCache,
  removeProjectIconEntry,
  sanitizeProjectIcon,
  withProjectIconSuppressed,
  type ProjectIconCacheEntry,
  type ProjectIconCacheFile,
} from "@/lib/project-icon-cache";

// The persistent cache is shared by every window through the git store. A
// module-level snapshot feeds `useSyncExternalStore`; writes are serialized and
// re-read the store first so two windows updating different paths do not lose
// each other's entries.

let cache: ProjectIconCacheFile = emptyProjectIconCache();
let hydrated = false;
let hydratePromise: Promise<void> | null = null;
const pending = new Set<string>();
// Paths detected in this window during this session, to tell "detected now"
// apart from a value loaded from disk.
const freshThisSession = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
// Render reads this snapshot instead of calling the clock during render; the
// store update paths below refresh it.
let snapshotNow = Date.now();
let writeQueue: Promise<void> = Promise.resolve();
// Ignore the event this window's own write just emitted.
let suppressSelfEventsUntil = 0;
let crossWindowListener: Promise<void> | null = null;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emitListeners(): void {
  snapshotNow = Date.now();
  version += 1;
  for (const listener of listeners) listener();
}

function freshEntry(path: string, now = snapshotNow): ProjectIconCacheEntry | null {
  const entry = cache.entries[path];
  if (!entry || !isProjectIconCacheEntryFresh(entry, now)) return null;
  if (!isSafeProjectIconSrc(entry.icon.src)) return null;
  return entry;
}

function applyLoadedCache(loaded: ProjectIconCacheFile): void {
  cache = pruneProjectIconCache(loaded, Date.now());
  freshThisSession.clear();
}

async function reloadFromStore(): Promise<void> {
  try {
    const raw = await gitStoreRead(PROJECT_ICON_CACHE_KEY);
    applyLoadedCache(parseProjectIconCache(raw));
    emitListeners();
  } catch (error) {
    console.error("Failed to reload the project icon cache:", error);
  }
}

function ensureCrossWindowSync(): void {
  if (crossWindowListener) return;
  crossWindowListener = listen(PROJECT_ICON_CACHE_EVENT, () => {
    if (Date.now() < suppressSelfEventsUntil) return;
    void reloadFromStore();
  })
    .then(() => undefined)
    .catch((error: unknown) => {
      console.error("Failed to subscribe to project icon cache changes:", error);
      crossWindowListener = null;
    });
}

function hydrate(): Promise<void> {
  ensureCrossWindowSync();
  if (hydrated) return Promise.resolve();
  if (!hydratePromise) {
    hydratePromise = (async () => {
      try {
        const raw = await gitStoreRead(PROJECT_ICON_CACHE_KEY);
        applyLoadedCache(parseProjectIconCache(raw));
      } catch (error) {
        console.error("Failed to read the project icon cache:", error);
      } finally {
        hydrated = true;
        emitListeners();
      }
    })();
  }
  return hydratePromise;
}

function mutateCache(mutate: (base: ProjectIconCacheFile) => ProjectIconCacheFile): Promise<void> {
  const run = writeQueue.then(async () => {
    let base: ProjectIconCacheFile;
    try {
      const raw = await gitStoreRead(PROJECT_ICON_CACHE_KEY);
      base = parseProjectIconCache(raw);
    } catch (error) {
      console.error("Failed to read the project icon cache:", error);
      base = cache;
    }
    const next = pruneProjectIconCache(mutate(base), Date.now());
    cache = next;
    emitListeners();
    try {
      await gitStoreWrite(PROJECT_ICON_CACHE_KEY, JSON.stringify(next));
    } catch (error) {
      // A failed write only drops persistence; the in-memory render still works.
      console.error("Failed to write the project icon cache:", error);
      return;
    }
    try {
      suppressSelfEventsUntil = Date.now() + 300;
      await emit(PROJECT_ICON_CACHE_EVENT, {});
    } catch (error) {
      console.error("Failed to announce the project icon cache change:", error);
    }
  });
  writeQueue = run.catch((error: unknown) => {
    console.error("Failed to update the project icon cache:", error);
  });
  return writeQueue;
}

async function runDetection(paths: readonly string[]): Promise<void> {
  if (paths.length === 0) return;
  for (const path of paths) pending.add(path);
  emitListeners();
  try {
    const icons = await repoDetectIcons([...paths]);
    const results = new Map<string, ProjectIcon | null>();
    const freshPaths: string[] = [];
    for (const path of paths) {
      const icon = sanitizeProjectIcon(icons[path]);
      results.set(path, icon);
      if (icon) freshPaths.push(path);
    }
    await mutateCache((base) => mergeProjectIconResults(base, results, Date.now()));
    for (const path of freshPaths) {
      if (freshEntry(path)) freshThisSession.add(path);
    }
  } catch (error) {
    console.error("Failed to detect project icons:", error);
  } finally {
    for (const path of paths) pending.delete(path);
    emitListeners();
  }
}

function requestDetection(paths: readonly string[]): void {
  ensureCrossWindowSync();
  const now = Date.now();
  const requested: string[] = [];
  for (const path of new Set(paths)) {
    if (!path || pending.has(path)) continue;
    if (freshEntry(path, now)) continue;
    requested.push(path);
  }
  if (requested.length === 0) return;
  void runDetection(requested);
}

export interface ProjectIconDetail {
  icon: ProjectIcon | null;
  /** `fresh` means this session probed it; `cache` means loaded from the store. */
  origin: "cache" | "fresh" | "none";
  savedAt: number | null;
  suppressed: boolean;
  loading: boolean;
}

/** Snapshot for a detail view; safe to read outside React. */
export function projectIconDetail(path: string | null | undefined): ProjectIconDetail {
  if (!path) {
    return { icon: null, origin: "none", savedAt: null, suppressed: false, loading: false };
  }
  const entry = freshEntry(path);
  const suppressed = cache.suppressed.includes(path);
  const loading = pending.has(path);
  if (!entry) {
    return { icon: null, origin: "none", savedAt: null, suppressed, loading };
  }
  return {
    icon: entry.icon,
    origin: freshThisSession.has(path) ? "fresh" : "cache",
    savedAt: entry.savedAt,
    suppressed,
    loading,
  };
}

/**
 * Automatically detected icons for the given directory paths. A path with no
 * icon, a hidden path, or one whose detection has not answered yet is absent
 * from the map, so `ProjectIconMark` falls back to the monogram.
 */
export function useProjectIcons(paths: readonly string[]): Map<string, ProjectIcon> {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version
  );
  const key = useMemo(
    () =>
      Array.from(new Set(paths.filter(Boolean)))
        .sort()
        .join("\n"),
    [paths]
  );

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const requested = key.split("\n").filter(Boolean);
    void hydrate().then(() => {
      if (!cancelled) requestDetection(requested);
    });
    return () => {
      cancelled = true;
    };
  }, [key]);

  const icons = new Map<string, ProjectIcon>();
  const suppressed = new Set(cache.suppressed);
  for (const path of paths) {
    if (!path || suppressed.has(path)) continue;
    const entry = freshEntry(path, snapshotNow);
    if (entry) icons.set(path, entry.icon);
  }
  return icons;
}

/** Detail snapshot for one path, hydrated and probed on mount. */
export function useProjectIconDetail(path: string | null | undefined): ProjectIconDetail {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version
  );

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    void hydrate().then(() => {
      if (!cancelled) requestDetection([path]);
    });
    return () => {
      cancelled = true;
    };
  }, [path]);

  return projectIconDetail(path);
}

/** Hides or restores a path's icon across every window. */
export async function setProjectIconSuppressed(path: string, suppressed: boolean): Promise<void> {
  if (!path) return;
  ensureCrossWindowSync();
  await mutateCache((base) => withProjectIconSuppressed(base, path, suppressed));
}

/** Drops the cached icon for one path and probes it again. */
export async function refreshProjectIcon(path: string): Promise<void> {
  if (!path) return;
  ensureCrossWindowSync();
  pending.add(path);
  freshThisSession.delete(path);
  emitListeners();
  try {
    await mutateCache((base) => removeProjectIconEntry(base, path));
    const icons = await repoDetectIcons([path]);
    const icon = sanitizeProjectIcon(icons[path]);
    const results = new Map<string, ProjectIcon | null>([[path, icon]]);
    await mutateCache((base) => mergeProjectIconResults(base, results, Date.now()));
    if (icon && freshEntry(path)) freshThisSession.add(path);
  } catch (error) {
    console.error("Failed to refresh the project icon:", error);
  } finally {
    pending.delete(path);
    emitListeners();
  }
}
