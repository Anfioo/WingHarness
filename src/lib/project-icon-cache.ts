// Persistent cache and pure helpers for automatically detected project icons.
//
// The cache lives in the git store (`project-icons.json` under the data
// directory) so every window sees the same icons, and it survives a restart.
// All rules here are pure so they can be unit-tested without Tauri.

import type { ProjectIcon } from "@/lib/git-core/types";

/** Store key in the git key/value store. */
export const PROJECT_ICON_CACHE_KEY = "project-icons";

/** Cross-window event emitted after a write. */
export const PROJECT_ICON_CACHE_EVENT = "project-icons-changed";

export const PROJECT_ICON_CACHE_VERSION = 1;

/** Detected icons stay valid for seven days. */
export const PROJECT_ICON_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** The cache keeps at most this many entries, newest first. */
export const PROJECT_ICON_CACHE_MAX_ENTRIES = 40;

/** Total budget for the `src` strings in one cache file (1.5 MiB). */
export const PROJECT_ICON_CACHE_MAX_SRC_CHARS = 1_572_864;

/** A data URL's own hard limit, mirroring git-core's `MAX_DATA_URL_LENGTH`. */
export const PROJECT_ICON_MAX_DATA_URL_LENGTH = 400 * 1024;

/** Remote icon URLs (favicon / GitHub avatar) are short links. */
export const PROJECT_ICON_MAX_REMOTE_URL_LENGTH = 2048;

export interface ProjectIconCacheEntry {
  icon: ProjectIcon;
  /** Epoch milliseconds when the icon was detected. */
  savedAt: number;
}

export interface ProjectIconCacheFile {
  version: 1;
  entries: Record<string, ProjectIconCacheEntry>;
  /** Paths whose owner chose to show the monogram instead. */
  suppressed: string[];
}

export function emptyProjectIconCache(): ProjectIconCacheFile {
  return { version: PROJECT_ICON_CACHE_VERSION, entries: {}, suppressed: [] };
}

const DATA_URL_PATTERN =
  /^data:image\/(?:png|webp|gif|jpeg|svg\+xml|x-icon);base64,[A-Za-z0-9+/]+={0,2}$/i;
const REMOTE_URL_PATTERN = /^https:\/\//i;

/**
 * Whether an icon `src` is safe to persist and render: an inline image data URL
 * or an https URL, each within its length limit.
 */
export function isSafeProjectIconSrc(src: unknown): src is string {
  if (typeof src !== "string" || src.length === 0) return false;
  if (src.startsWith("data:")) {
    return src.length <= PROJECT_ICON_MAX_DATA_URL_LENGTH && DATA_URL_PATTERN.test(src);
  }
  if (!REMOTE_URL_PATTERN.test(src)) return false;
  if (src.length > PROJECT_ICON_MAX_REMOTE_URL_LENGTH) return false;
  try {
    const url = new URL(src);
    return url.protocol === "https:" && url.hostname.length > 0;
  } catch {
    return false;
  }
}

export function sanitizeProjectIcon(icon: unknown): ProjectIcon | null {
  if (!icon || typeof icon !== "object") return null;
  const candidate = icon as Partial<ProjectIcon>;
  if (candidate.type !== "image" || !isSafeProjectIconSrc(candidate.src)) return null;
  return {
    type: "image",
    src: candidate.src,
    source: typeof candidate.source === "string" && candidate.source ? candidate.source : "file",
    label: typeof candidate.label === "string" ? candidate.label : "",
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses a stored cache document, dropping malformed entries and wrong versions. */
export function parseProjectIconCache(raw: string | null | undefined): ProjectIconCacheFile {
  if (!raw) return emptyProjectIconCache();
  let document: unknown;
  try {
    document = JSON.parse(raw);
  } catch {
    return emptyProjectIconCache();
  }
  if (!isRecord(document) || document.version !== PROJECT_ICON_CACHE_VERSION) {
    return emptyProjectIconCache();
  }
  const entries: Record<string, ProjectIconCacheEntry> = {};
  if (isRecord(document.entries)) {
    for (const [path, rawEntry] of Object.entries(document.entries)) {
      if (!path || !isRecord(rawEntry)) continue;
      const icon = sanitizeProjectIcon(rawEntry.icon);
      const savedAt = rawEntry.savedAt;
      if (!icon || typeof savedAt !== "number" || !Number.isFinite(savedAt) || savedAt <= 0) {
        continue;
      }
      entries[path] = { icon, savedAt };
    }
  }
  const suppressed: string[] = [];
  if (Array.isArray(document.suppressed)) {
    for (const item of document.suppressed) {
      if (typeof item === "string" && item && !suppressed.includes(item)) suppressed.push(item);
    }
  }
  return { version: PROJECT_ICON_CACHE_VERSION, entries, suppressed };
}

export function isProjectIconCacheEntryFresh(
  entry: Pick<ProjectIconCacheEntry, "savedAt">,
  now = Date.now()
): boolean {
  return (
    Number.isFinite(entry.savedAt) &&
    entry.savedAt > 0 &&
    now - entry.savedAt <= PROJECT_ICON_CACHE_TTL_MS
  );
}

/**
 * Applies the TTL, the 40-entry cap and the 1.5 MB `src` budget, keeping the
 * newest entries first. Returns a new cache and never mutates the input.
 */
export function pruneProjectIconCache(
  cache: ProjectIconCacheFile,
  now = Date.now()
): ProjectIconCacheFile {
  const fresh = Object.entries(cache.entries)
    .filter(([, entry]) => isProjectIconCacheEntryFresh(entry, now))
    .sort(([, a], [, b]) => b.savedAt - a.savedAt);

  const entries: Record<string, ProjectIconCacheEntry> = {};
  let totalSrcChars = 0;
  for (const [path, entry] of fresh) {
    if (Object.keys(entries).length >= PROJECT_ICON_CACHE_MAX_ENTRIES) break;
    const chars = entry.icon.src.length;
    if (totalSrcChars + chars > PROJECT_ICON_CACHE_MAX_SRC_CHARS) continue;
    entries[path] = entry;
    totalSrcChars += chars;
  }

  return {
    version: PROJECT_ICON_CACHE_VERSION,
    entries,
    suppressed: Array.from(new Set(cache.suppressed)),
  };
}

/**
 * Merges fresh detection results into a cache: a valid icon replaces (or adds)
 * the entry, while a missing result deletes it. Entries that can never be
 * persisted (unsafe `src`) are treated as missing.
 */
export function mergeProjectIconResults(
  cache: ProjectIconCacheFile,
  results: ReadonlyMap<string, ProjectIcon | null | undefined>,
  now = Date.now()
): ProjectIconCacheFile {
  const entries = { ...cache.entries };
  for (const [path, rawIcon] of results) {
    if (!path) continue;
    const icon = sanitizeProjectIcon(rawIcon);
    if (icon) entries[path] = { icon, savedAt: now };
    else delete entries[path];
  }
  return pruneProjectIconCache({ ...cache, entries }, now);
}

/** Removes one path's cached icon; the path itself stays suppressed or not. */
export function removeProjectIconEntry(
  cache: ProjectIconCacheFile,
  path: string
): ProjectIconCacheFile {
  if (!(path in cache.entries)) return cache;
  const entries = { ...cache.entries };
  delete entries[path];
  return { ...cache, entries };
}

/** Adds or removes a path from the suppressed list. */
export function withProjectIconSuppressed(
  cache: ProjectIconCacheFile,
  path: string,
  suppressed: boolean
): ProjectIconCacheFile {
  const next = new Set(cache.suppressed);
  if (suppressed) {
    if (!path) return cache;
    next.add(path);
  } else {
    next.delete(path);
  }
  return { ...cache, suppressed: Array.from(next) };
}

export type ProjectIconSourceKind =
  "file" | "declared" | "favicon" | "github" | "unknown" | "monogram";

/** Maps a stored `ProjectIcon.source` (or a missing icon) to a display kind. */
export function projectIconSourceKind(source: string | null | undefined): ProjectIconSourceKind {
  switch (source) {
    case "file":
    case "declared":
    case "favicon":
    case "github":
      return source;
    case undefined:
    case null:
    case "":
      return "monogram";
    default:
      return "unknown";
  }
}

/** A data URL is too long to show whole; summarize it as MIME type and size. */
export function summarizeProjectIconUrl(url: string): string {
  if (!url.startsWith("data:")) return url;
  const match = /^data:(image\/[A-Za-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(url);
  if (!match) return url;
  const payload = match[2] ?? "";
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  const bytes = Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
  const size =
    bytes < 1024
      ? `${bytes} B`
      : bytes < 1024 * 1024
        ? `${(bytes / 1024).toFixed(1)} KB`
        : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `data:${match[1]};base64,… (${size})`;
}
