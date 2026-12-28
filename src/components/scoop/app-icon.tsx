import { useEffect, useState } from "react";
import { scoopAppFavicon } from "@/commands";
import type { ScoopApp } from "@/commands/services/scoop/types";
import { ProjectIconMark } from "@/components/git/project-icon";
import { systemFileIcon } from "@/lib/space-preview/bridge";
import { cn } from "@/lib/utils";

const FAVICON_CACHE_LIMIT = 256;
const faviconCache = new Map<string, Promise<string | null>>();

/** Deduplicates homepage favicon requests across rows and renders. */
function faviconFor(homepage: string): Promise<string | null> {
  let pending = faviconCache.get(homepage);
  if (!pending) {
    pending = scoopAppFavicon(homepage).catch(() => null);
    if (faviconCache.size >= FAVICON_CACHE_LIMIT) {
      const oldest = faviconCache.keys().next().value;
      if (oldest !== undefined) faviconCache.delete(oldest);
    }
    faviconCache.set(homepage, pending);
  }
  return pending;
}

interface ResolvedSources {
  key: string;
  /** Candidate data URLs in priority order; `index` is the one on screen. */
  srcs: string[];
  index: number;
}

/**
 * The icon of an installed Scoop app: its own manifest icon through the
 * shell, else its homepage favicon (fetched and cached by the backend), else
 * a monogram. A failed image falls through to the next source.
 */
export function ScoopAppIcon({
  app,
  size = 28,
  className,
}: {
  app: ScoopApp;
  size?: number;
  className?: string;
}) {
  const key = `${app.name}\u0000${app.iconPath ?? ""}\u0000${app.homepage ?? ""}`;
  const [resolved, setResolved] = useState<ResolvedSources | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const srcs: string[] = [];
      if (app.iconPath) {
        const icon = await systemFileIcon(app.name, app.iconPath);
        if (!alive) return;
        if (icon) srcs.push(icon);
      }
      if (app.homepage) {
        const favicon = await faviconFor(app.homepage);
        if (!alive) return;
        if (favicon) srcs.push(favicon);
      }
      if (alive) setResolved({ key, srcs, index: 0 });
    })();
    return () => {
      alive = false;
    };
  }, [key, app.name, app.iconPath, app.homepage]);

  const current = resolved?.key === key ? resolved : null;
  const src = current ? current.srcs[current.index] : undefined;

  let content;
  if (!current) {
    content = <span aria-hidden className="bg-muted size-full rounded-md" />;
  } else if (src) {
    content = (
      <img
        src={src}
        alt=""
        draggable={false}
        className="size-full rounded-md object-contain"
        onError={() =>
          setResolved((value) =>
            value && value.key === key ? { ...value, index: value.index + 1 } : value
          )
        }
      />
    );
  } else {
    content = <ProjectIconMark name={app.name} className="size-full" />;
  }

  return (
    <span
      aria-hidden
      className={cn("inline-flex shrink-0 items-center justify-center", className)}
      style={{ width: size, height: size }}
    >
      {content}
    </span>
  );
}
