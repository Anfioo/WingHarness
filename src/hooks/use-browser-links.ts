import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { browser as browserCommands, type Link } from "@/commands";
import i18n from "@/i18n";

/**
 * The browser's bookmarks.
 *
 * The backend owns the file: a save or a remove answers with the whole sorted
 * list and emits `browser:links-changed`. This hook adopts those answers, so it
 * never re-reads the file after a write — the event already carries the result.
 */
export type BrowserLinks = {
  links: Link[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /** Adds or updates one bookmark; an empty `id` means a new one. */
  save: (link: Link) => Promise<void>;
  remove: (id: string) => Promise<void>;
};

/** Replaces the entry with the same id in place, or appends a new one. */
export function mergeLink(list: readonly Link[], next: Link): Link[] {
  const index = list.findIndex((link) => link.id === next.id);
  if (index < 0) return [...list, next];

  const merged = [...list];
  merged[index] = next;
  return merged;
}

/** The copy a failed read is shown as; the raw error never reaches the UI. */
function errorMessage(error: unknown): string {
  const code = browserCommands.isBrowserError(error) ? error.code : "internal";
  return i18n.t(browserCommands.browserErrorKey(code));
}

export function useBrowserLinks(): BrowserLinks {
  const [links, setLinks] = useState<Link[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // A save needs the list as it is right now, not as it was when the hook ran.
  const linksRef = useRef(links);
  linksRef.current = links;

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const file = await browserCommands.linksList();
      setLinks(file.links);
      setError(null);
    } catch (failure) {
      console.error("Failed to load browser bookmarks:", failure);
      setError(errorMessage(failure));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Listen before reading, so a write that lands during the first read is not
    // lost between the two.
    const unlisten = listen<{ links: Link[] }>(browserCommands.BROWSER_LINKS_CHANGED, (event) => {
      setLinks(event.payload.links);
      setError(null);
    });

    void refresh();

    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [refresh]);

  const save = useCallback(async (link: Link) => {
    const creating = link.id === "";
    const next: Link = creating ? { ...link, createdAt: Math.floor(Date.now() / 1000) } : link;

    const list = creating ? [...linksRef.current, next] : mergeLink(linksRef.current, next);

    const file = await browserCommands.linksSave(list);
    setLinks(file.links);
  }, []);

  const remove = useCallback(async (id: string) => {
    const file = await browserCommands.linksRemove(id);
    setLinks(file.links);
  }, []);

  return { links, loading, error, refresh, save, remove };
}
