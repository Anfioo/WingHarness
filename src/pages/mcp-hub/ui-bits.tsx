import type * as React from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

/** Minimal switch built on native button + tailwind; no shadcn switch installed. */
export function Switch({
  checked,
  onChange,
  disabled,
  className,
  ...rest
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  className?: string;
} & Omit<
  React.ComponentProps<"button">,
  "type" | "role" | "aria-checked" | "onClick" | "onChange"
>) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors",
        "focus-visible:outline-foreground outline-none focus-visible:outline-2 focus-visible:outline-offset-2",
        "disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "bg-primary" : "bg-input",
        className
      )}
      {...rest}
    >
      <span
        className={cn(
          "bg-background pointer-events-none block size-4 rounded-full shadow ring-0 transition-transform",
          checked ? "translate-x-4" : "translate-x-0.5"
        )}
      />
    </button>
  );
}

type BadgeTone = "green" | "gray" | "amber" | "red" | "blue";

// Tinted backgrounds carry the tone; the text stays foreground so it keeps
// its contrast in both appearances and in user presets.
const toneClass: Record<BadgeTone, string> = {
  green: "bg-emerald-500/15 text-foreground",
  gray: "bg-muted text-foreground",
  amber: "bg-amber-500/15 text-foreground",
  red: "bg-destructive/15 text-foreground",
  blue: "bg-sky-500/15 text-foreground",
};

export function Badge({
  tone,
  className,
  children,
}: {
  tone: BadgeTone;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
        toneClass[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

export function InlineError({
  id,
  message,
  detail,
  onRetry,
  retrying,
}: {
  id?: string;
  message: string;
  detail?: string;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const { t } = useAppTranslation();
  return (
    <div
      id={id}
      role="alert"
      className="border-border bg-muted/40 text-foreground flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm"
    >
      <AlertTriangle className="size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="break-words">{message}</p>
        {detail && <p className="mt-0.5 text-xs break-words">{detail}</p>}
      </div>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry} disabled={retrying}>
          {retrying ? <Loader2 className="size-4 animate-spin" /> : null}
          {t("mcphub.retry")}
        </Button>
      )}
    </div>
  );
}
