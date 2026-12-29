import { useEffect, useState } from "react";
import { terminalIconData } from "@/commands";

const iconCache = new Map<string, Promise<string | null>>();

function looksLikePath(icon: string): boolean {
  return /[/\\]/.test(icon) || /\.(png|jpe?g|gif|webp|bmp|ico)$/i.test(icon);
}

function loadIcon(path: string): Promise<string | null> {
  let pending = iconCache.get(path);
  if (!pending) {
    pending = terminalIconData(path).catch(() => null);
    iconCache.set(path, pending);
  }
  return pending;
}

/**
 * Renders a profile icon: an emoji / short text directly, or an image file path
 * as a cached data URL. Missing, loading and failed icons render nothing.
 */
export function ProfileIcon({ icon }: { icon: string }) {
  const trimmed = icon.trim();
  const isPath = trimmed !== "" && looksLikePath(trimmed);
  const [loaded, setLoaded] = useState<{ path: string; url: string } | null>(null);

  useEffect(() => {
    if (!isPath) return;
    let alive = true;
    void loadIcon(trimmed).then((result) => {
      if (alive && result) setLoaded({ path: trimmed, url: result });
    });
    return () => {
      alive = false;
    };
  }, [isPath, trimmed]);

  if (!trimmed) return null;
  if (isPath) {
    if (loaded?.path !== trimmed) return null;
    return (
      <img src={loaded.url} alt="" draggable={false} className="size-3.5 shrink-0 object-contain" />
    );
  }
  return (
    <span aria-hidden="true" className="text-[11px] leading-none">
      {icon}
    </span>
  );
}
