import { describe, expect, it } from "vitest";
import type { ProjectIcon } from "@/lib/git-core/types";
import {
  PROJECT_ICON_CACHE_MAX_ENTRIES,
  PROJECT_ICON_CACHE_TTL_MS,
  PROJECT_ICON_MAX_DATA_URL_LENGTH,
  emptyProjectIconCache,
  isProjectIconCacheEntryFresh,
  isSafeProjectIconSrc,
  mergeProjectIconResults,
  parseProjectIconCache,
  projectIconSourceKind,
  pruneProjectIconCache,
  removeProjectIconEntry,
  summarizeProjectIconUrl,
  withProjectIconSuppressed,
  type ProjectIconCacheFile,
} from "./project-icon-cache";

function pngIcon(src: string, source: ProjectIcon["source"] = "file"): ProjectIcon {
  return { type: "image", src, source, label: "public/favicon.png" };
}

const SMALL_PNG = "data:image/png;base64,iVBORw0KGgo=";

function cacheWith(
  entries: Record<string, { icon: ProjectIcon; savedAt: number }>,
  suppressed: string[] = []
): ProjectIconCacheFile {
  return { version: 1, entries, suppressed };
}

describe("isSafeProjectIconSrc", () => {
  it("accepts inline image data URLs and https URLs", () => {
    expect(isSafeProjectIconSrc(SMALL_PNG)).toBe(true);
    expect(isSafeProjectIconSrc("data:image/webp;base64,UklGRg==")).toBe(true);
    expect(isSafeProjectIconSrc("data:image/gif;base64,R0lGODlh")).toBe(true);
    expect(isSafeProjectIconSrc("data:image/jpeg;base64,/9j/")).toBe(true);
    expect(isSafeProjectIconSrc("data:image/svg+xml;base64,PHN2Zz4=")).toBe(true);
    expect(isSafeProjectIconSrc("data:image/x-icon;base64,AAABAA==")).toBe(true);
    expect(isSafeProjectIconSrc("https://github.com/octocat.png?size=64")).toBe(true);
  });

  it("rejects unsafe schemes, inline scripts and blank values", () => {
    expect(isSafeProjectIconSrc("")).toBe(false);
    expect(isSafeProjectIconSrc("data:text/html;base64,PHNjcmlwdD4=")).toBe(false);
    expect(isSafeProjectIconSrc("javascript:alert(1)")).toBe(false);
    expect(isSafeProjectIconSrc("http://example.com/favicon.ico")).toBe(false);
    expect(isSafeProjectIconSrc("https://")).toBe(false);
    expect(isSafeProjectIconSrc("data:image/png;base64,")).toBe(false);
    expect(isSafeProjectIconSrc("data:image/png;base64,AAAA<script>")).toBe(false);
  });

  it("enforces length limits on data URLs and remote URLs", () => {
    const tooBigData = `data:image/png;base64,${"A".repeat(PROJECT_ICON_MAX_DATA_URL_LENGTH)}`;
    expect(isSafeProjectIconSrc(tooBigData)).toBe(false);
    const overLongHttps = `https://example.com/${"a".repeat(2100)}`;
    expect(isSafeProjectIconSrc(overLongHttps)).toBe(false);
  });
});

describe("parseProjectIconCache", () => {
  it("returns an empty cache for missing, broken or mismatched documents", () => {
    expect(parseProjectIconCache(null)).toEqual(emptyProjectIconCache());
    expect(parseProjectIconCache("{not json")).toEqual(emptyProjectIconCache());
    expect(parseProjectIconCache(JSON.stringify({ version: 2, entries: {} }))).toEqual(
      emptyProjectIconCache()
    );
    expect(parseProjectIconCache(JSON.stringify([]))).toEqual(emptyProjectIconCache());
  });

  it("drops malformed entries and dedupes the suppressed list", () => {
    const raw = JSON.stringify({
      version: 1,
      entries: {
        "/ok": { icon: pngIcon(SMALL_PNG, "declared"), savedAt: 1000 },
        "/bad-src": { icon: pngIcon("javascript:alert(1)"), savedAt: 1000 },
        "/bad-time": { icon: pngIcon(SMALL_PNG), savedAt: "now" },
        "/not-object": "nope",
      },
      suppressed: ["/a", "/a", 7, "", "/b"],
    });
    const parsed = parseProjectIconCache(raw);
    expect(Object.keys(parsed.entries)).toEqual(["/ok"]);
    expect(parsed.entries["/ok"]?.icon.source).toBe("declared");
    expect(parsed.suppressed).toEqual(["/a", "/b"]);
  });
});

describe("pruneProjectIconCache", () => {
  it("drops expired entries at the TTL boundary", () => {
    const now = PROJECT_ICON_CACHE_TTL_MS + 10_000_000;
    const cache = cacheWith({
      "/fresh": { icon: pngIcon(SMALL_PNG), savedAt: now - (PROJECT_ICON_CACHE_TTL_MS - 1) },
      "/edge": { icon: pngIcon(SMALL_PNG), savedAt: now - PROJECT_ICON_CACHE_TTL_MS },
      "/old": { icon: pngIcon(SMALL_PNG), savedAt: now - PROJECT_ICON_CACHE_TTL_MS - 1 },
    });
    expect(isProjectIconCacheEntryFresh(cache.entries["/fresh"]!, now)).toBe(true);
    expect(isProjectIconCacheEntryFresh(cache.entries["/edge"]!, now)).toBe(true);
    expect(isProjectIconCacheEntryFresh(cache.entries["/old"]!, now)).toBe(false);
    expect(Object.keys(pruneProjectIconCache(cache, now).entries).sort()).toEqual([
      "/edge",
      "/fresh",
    ]);
  });

  it("keeps at most 40 entries, newest first", () => {
    const now = 10_000_000;
    const entries: Record<string, { icon: ProjectIcon; savedAt: number }> = {};
    for (let index = 0; index < PROJECT_ICON_CACHE_MAX_ENTRIES + 5; index += 1) {
      entries[`/p${index}`] = { icon: pngIcon(SMALL_PNG), savedAt: now - index };
    }
    const pruned = pruneProjectIconCache(cacheWith(entries), now);
    expect(Object.keys(pruned.entries)).toHaveLength(PROJECT_ICON_CACHE_MAX_ENTRIES);
    expect("/p0" in pruned.entries).toBe(true);
    expect("/p39" in pruned.entries).toBe(true);
    expect("/p40" in pruned.entries).toBe(false);
  });

  it("keeps the total src length within 1.5 MB and skips entries that do not fit", () => {
    const now = 10_000_000;
    // Four nearly-maximal data URLs total more than the 1.5 MiB budget.
    const big = `data:image/png;base64,${"A".repeat(PROJECT_ICON_MAX_DATA_URL_LENGTH - 40)}`;
    const cache = cacheWith({
      "/a": { icon: pngIcon(big), savedAt: now },
      "/b": { icon: pngIcon(big), savedAt: now - 1 },
      "/c": { icon: pngIcon(big), savedAt: now - 2 },
      "/d": { icon: pngIcon(big), savedAt: now - 3 },
      "/tiny": { icon: pngIcon(SMALL_PNG), savedAt: now - 4 },
    });
    const pruned = pruneProjectIconCache(cache, now);
    expect("/a" in pruned.entries).toBe(true);
    expect("/b" in pruned.entries).toBe(true);
    expect("/c" in pruned.entries).toBe(true);
    // The fourth large entry would cross the budget; the small one still fits.
    expect("/d" in pruned.entries).toBe(false);
    expect("/tiny" in pruned.entries).toBe(true);
    const total = Object.values(pruned.entries).reduce(
      (sum, entry) => sum + entry.icon.src.length,
      0
    );
    expect(total).toBeLessThanOrEqual(1_572_864);
  });
});

describe("cache mutations", () => {
  it("merges fresh results, deleting paths with no icon", () => {
    const now = 10_000_000;
    const base = cacheWith({
      "/keep": { icon: pngIcon(SMALL_PNG), savedAt: now - 100 },
      "/gone": { icon: pngIcon(SMALL_PNG), savedAt: now - 100 },
    });
    const results = new Map<string, ProjectIcon | null>([
      ["/new", pngIcon(SMALL_PNG, "github")],
      ["/gone", null],
      ["/unsafe", pngIcon("data:text/html;base64,AAAA")],
    ]);
    const merged = mergeProjectIconResults(base, results, now);
    expect(merged.entries["/keep"]?.savedAt).toBe(now - 100);
    expect(merged.entries["/new"]?.icon.source).toBe("github");
    expect(merged.entries["/new"]?.savedAt).toBe(now);
    expect("/gone" in merged.entries).toBe(false);
    expect("/unsafe" in merged.entries).toBe(false);
  });

  it("adds and removes suppressed paths without duplicates", () => {
    const base = emptyProjectIconCache();
    const hidden = withProjectIconSuppressed(base, "/p", true);
    expect(hidden.suppressed).toEqual(["/p"]);
    expect(withProjectIconSuppressed(hidden, "/p", true).suppressed).toEqual(["/p"]);
    expect(withProjectIconSuppressed(hidden, "/p", false).suppressed).toEqual([]);
    expect(base.suppressed).toEqual([]);
  });

  it("removes one entry without touching the others", () => {
    const base = cacheWith({
      "/a": { icon: pngIcon(SMALL_PNG), savedAt: 1 },
      "/b": { icon: pngIcon(SMALL_PNG), savedAt: 2 },
    });
    const next = removeProjectIconEntry(base, "/a");
    expect(Object.keys(next.entries)).toEqual(["/b"]);
    expect("/a" in base.entries).toBe(true);
  });
});

describe("projectIconSourceKind", () => {
  it("maps every known source and falls back for missing or unknown ones", () => {
    expect(projectIconSourceKind("file")).toBe("file");
    expect(projectIconSourceKind("declared")).toBe("declared");
    expect(projectIconSourceKind("favicon")).toBe("favicon");
    expect(projectIconSourceKind("github")).toBe("github");
    expect(projectIconSourceKind("custom")).toBe("unknown");
    expect(projectIconSourceKind(null)).toBe("monogram");
    expect(projectIconSourceKind(undefined)).toBe("monogram");
  });
});

describe("summarizeProjectIconUrl", () => {
  it("summarizes a data URL as MIME type and decoded size", () => {
    expect(summarizeProjectIconUrl("data:image/png;base64,AAAA")).toBe(
      "data:image/png;base64,… (3 B)"
    );
    expect(summarizeProjectIconUrl(`data:image/png;base64,${"A".repeat(1400)}`)).toBe(
      "data:image/png;base64,… (1.0 KB)"
    );
    expect(summarizeProjectIconUrl(`data:image/png;base64,${"A".repeat(1_400_000)}`)).toBe(
      "data:image/png;base64,… (1.0 MB)"
    );
  });

  it("leaves remote and malformed URLs untouched", () => {
    expect(summarizeProjectIconUrl("https://github.com/octocat.png?size=64")).toBe(
      "https://github.com/octocat.png?size=64"
    );
    expect(summarizeProjectIconUrl("data:image/png;base64")).toBe("data:image/png;base64");
  });
});
