import { useEffect, useState } from "react";
import { SquareTerminal } from "lucide-react";
import { terminalDefaultIcon, terminalIconData, type TerminalProfile } from "@/commands";
import { profileIconSource, TERMINAL_ICONS } from "@/lib/terminal/profiles";
import { cn } from "@/lib/utils";

const iconCache = new Map<string, Promise<string | null>>();

function loadIcon(path: string): Promise<string | null> {
  const cached = iconCache.get(path);
  if (cached) return cached;

  const request =
    path === TERMINAL_ICONS.terminal
      ? terminalDefaultIcon().then((file) => (file ? terminalIconData(file) : null))
      : terminalIconData(path);
  const pending = request
    .catch(() => null)
    .then((url) => {
      // Missing files and incomplete paths typed in the editor must be retryable.
      if (!url) iconCache.delete(path);
      return url;
    });
  iconCache.set(path, pending);
  return pending;
}

type ProfileIconProps = {
  profile?: TerminalProfile | null;
  /** Show a specific preset rather than inferring the current profile's icon. */
  icon?: string;
  large?: boolean;
  onUnavailable?: (failed: boolean) => void;
};

/** Keep a visible terminal glyph while loading or if a package/file is missing. */
export function ProfileIcon({ profile, icon, large, onUnavailable }: ProfileIconProps) {
  const source = icon ?? profileIconSource(profile);
  const isImage = /[/\\]/.test(source) || /\.(png|jpe?g|gif|webp|bmp|ico)"?$/i.test(source);
  const [loaded, setLoaded] = useState<{ path: string; url: string | null } | null>(null);
  const url = loaded?.path === source ? loaded.url : undefined;

  useEffect(() => {
    if (!isImage) return;
    let alive = true;
    void loadIcon(source).then((result) => {
      if (alive) setLoaded({ path: source, url: result });
    });
    return () => {
      alive = false;
    };
  }, [isImage, source]);

  const failed = isImage && url === null;
  useEffect(() => {
    onUnavailable?.(failed);
  }, [failed, onUnavailable]);

  if (!isImage) {
    return (
      <span
        aria-hidden="true"
        className={cn("truncate leading-none", large ? "max-w-full text-lg" : "max-w-12 text-xs")}
      >
        {source}
      </span>
    );
  }
  const size = large ? "size-6" : "size-4";
  if (!url) return <SquareTerminal aria-hidden="true" className={cn(size, "shrink-0")} />;
  return (
    <img
      key={source}
      src={url}
      alt=""
      draggable={false}
      className={cn(size, "shrink-0 object-contain")}
      onError={() => {
        iconCache.delete(source);
        setLoaded({ path: source, url: null });
      }}
    />
  );
}
