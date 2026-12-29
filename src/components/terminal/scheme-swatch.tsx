import type { ITheme } from "@xterm/xterm";
import { cn } from "@/lib/utils";

const PALETTE_KEYS = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;

/** A compact 16-colour palette on the theme's own background. */
export function SchemeSwatch({ theme, className }: { theme: ITheme; className?: string }) {
  const background = theme.background ?? "#0c0c0c";
  const foreground = theme.foreground ?? "#cccccc";
  return (
    <span
      aria-hidden="true"
      data-slot="scheme-swatch"
      className={cn(
        "border-border inline-grid shrink-0 grid-cols-8 gap-px rounded-sm border p-0.5",
        className
      )}
      style={{ backgroundColor: background }}
    >
      {PALETTE_KEYS.map((key) => (
        <span
          key={key}
          className="size-2 rounded-[1px]"
          style={{ backgroundColor: theme[key] ?? foreground }}
        />
      ))}
    </span>
  );
}
