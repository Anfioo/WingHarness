import { useEffect, useMemo, useSyncExternalStore } from "react";
import { repoDetectIcons } from "@/commands";
import type { ProjectIcon } from "@/lib/git-core/types";

// Detection runs once per repository per app session. Both the picker and the
// repository window ask for the same paths, so requests are deduplicated here.
const cache = new Map<string, ProjectIcon | null>();
const pending = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emit(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/**
 * Automatically detected icons for the given repository paths. A path with no
 * icon (or whose detection has not answered yet) is absent from the map.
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
    const requested = key.split("\n").filter((path) => !cache.has(path) && !pending.has(path));
    if (requested.length === 0) return;
    for (const path of requested) pending.add(path);
    void repoDetectIcons(requested)
      .then((icons) => {
        for (const path of requested) {
          cache.set(path, icons[path] ?? null);
          pending.delete(path);
        }
        emit();
      })
      .catch(() => {
        for (const path of requested) pending.delete(path);
      });
  }, [key]);

  const icons = new Map<string, ProjectIcon>();
  for (const path of paths) {
    const icon = cache.get(path);
    if (icon) icons.set(path, icon);
  }
  return icons;
}
