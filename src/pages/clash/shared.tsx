import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { ChevronDown, Loader2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

/** Core state as far as the page can honestly tell. */
export type CoreStatus = "loading" | "unknown" | "stopped" | "running";

export type PromptState = {
  title: string;
  /** Visible field label; falls back to the title when omitted. */
  label?: string;
  value: string;
  placeholder?: string;
  multiline?: boolean;
  /** Verb for the submit button; falls back to the generic confirm label. */
  confirmLabel?: string;
  onSubmit: (value: string) => void | Promise<void>;
};

/** Size in the unit a person would read: `12.4 MB`, `820 KB`, `96 B`. */
export function formatBytes(size: number): string {
  const units = ["B", "KB", "MB", "GB"];
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  // Bytes are whole; a rate computed over a fractional interval is not, and
  // printing that raw would show `78.20136852394917 B`.
  return `${unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** Time constant of the displayed speed's moving average, in seconds. */
const RATE_SMOOTHING_SECONDS = 1.5;

/**
 * Byte rates come from differencing cumulative counters once a second, so a
 * bursty transfer makes the raw figure leap between near-zero and megabytes.
 * An exponential moving average keeps the readout and its chart readable while
 * still following a real change within a few seconds.
 */
export function smoothRate(previous: number, next: number, seconds: number): number {
  const weight = 1 - Math.exp(-seconds / RATE_SMOOTHING_SECONDS);
  return previous + (next - previous) * weight;
}

/**
 * Rounds a rate up to the next readable step — 1, 2 or 5 in binary units — so
 * an axis label stays a round number and small wobbles do not rescale a plot.
 */
export function niceCeiling(value: number): number {
  if (value <= 0) return 1;
  let unit = 1;
  while (value >= unit * 1024 && unit < 1024 ** 3) unit *= 1024;
  const scaled = value / unit;
  const magnitude = 10 ** Math.floor(Math.log10(scaled));
  const ratio = scaled / magnitude;
  const step = ratio <= 1 ? 1 : ratio <= 2 ? 2 : ratio <= 5 ? 5 : 10;
  return Math.max(1, step * magnitude * unit);
}

/** Normalizes thrown values from Tauri commands into readable detail. */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Compact wall-clock label for stale-data notes: `14:05:09`. */
export function formatClock(at: number): string {
  return new Date(at).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  /** Accessible name for the button group. */
  label: string;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "bg-muted flex max-w-full min-w-0 shrink-0 items-center gap-0.5 overflow-x-auto rounded-md p-0.5",
        className
      )}
    >
      {options.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            onFocus={(event) =>
              event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" })
            }
            className={cn(
              "focus-visible:outline-foreground shrink-0 rounded px-2.5 py-1 text-xs transition-colors outline-none focus-visible:outline-2 focus-visible:-outline-offset-2",
              active
                ? "bg-background text-foreground font-medium shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export function IconButton({
  title,
  onClick,
  disabled,
  children,
  className,
}: {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      className={cn("size-8", className)}
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

export function Empty({
  icon: Icon,
  text,
  action,
}: {
  icon?: LucideIcon;
  text: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2.5 px-6 py-10 text-center">
      {Icon && (
        <span className="bg-muted/70 text-muted-foreground flex size-10 items-center justify-center rounded-full">
          <Icon aria-hidden="true" className="size-4" />
        </span>
      )}
      <p className="text-muted-foreground max-w-80 text-sm leading-relaxed">{text}</p>
      {action && <div className="mt-0.5">{action}</div>}
    </div>
  );
}

/** Short first-load placeholder; never used once data has arrived. */
export function Loading({ text }: { text: string }) {
  return (
    <div
      role="status"
      className="text-muted-foreground flex items-center justify-center gap-2 px-6 py-10 text-xs"
    >
      <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
      <span>{text}</span>
    </div>
  );
}

/** Marks retained data as out of date after a failed refresh. */
export function StaleNote({
  updatedAt,
  error,
}: {
  updatedAt: number | null;
  error?: string | null;
}) {
  const { t } = useAppTranslation();
  return (
    <span
      className="text-muted-foreground inline-flex shrink-0 items-center gap-1 text-xs"
      title={error ?? undefined}
    >
      <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
      {t("clash.status.stale", { time: updatedAt ? formatClock(updatedAt) : "—" })}
    </span>
  );
}

/** A persistent failure message a reader can expand in place. */
export function ErrorNote({ message }: { message: string }) {
  const { t } = useAppTranslation();
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <div className="text-foreground flex items-start gap-1.5 text-xs">
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        aria-controls={id}
        title={expanded ? t("clash.actions.collapseError") : message}
        className="focus-visible:outline-foreground flex min-w-0 flex-1 items-start gap-1 rounded-sm text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <span
          id={id}
          className={cn(
            "block min-w-0 flex-1",
            expanded ? "break-words whitespace-pre-wrap" : "truncate"
          )}
        >
          {message}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "text-muted-foreground mt-0.5 size-3 shrink-0 transition-transform",
            expanded && "rotate-180"
          )}
        />
        <span className="sr-only">
          {expanded ? t("clash.actions.collapseError") : t("clash.actions.expandError")}
        </span>
      </button>
    </div>
  );
}

export function PromptDialog({
  state,
  labels,
  onChange,
  onClose,
}: {
  state: PromptState | null;
  labels: { confirm: string; cancel: string; required: string };
  onChange: (value: string) => void;
  onClose: () => void;
}) {
  const baseId = useId();
  const fieldId = `${baseId}-field`;
  const errorId = `${baseId}-error`;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = state !== null;
  // Controlled dialogs have no Radix trigger to return focus to; remember the
  // control that opened this one while it is still the active element.
  const triggerRef = useRef<HTMLElement | null>(null);
  const previousOpen = useRef(false);
  if (open && !previousOpen.current && typeof document !== "undefined") {
    triggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  previousOpen.current = open;

  useEffect(() => {
    if (!open) {
      setBusy(false);
      setError(null);
    }
  }, [open]);

  const submit = async () => {
    if (!state || busy) return;
    const value = state.value.trim();
    if (!value) {
      setError(labels.required);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await state.onSubmit(value);
      onClose();
    } catch (cause) {
      // Keep the field and its text so the failure can be retried in place.
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const trigger = triggerRef.current;
          triggerRef.current = null;
          if (trigger?.isConnected) trigger.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="pe-8">{state?.title ?? ""}</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor={fieldId}>{state?.label ?? state?.title ?? ""}</Label>
            {state?.multiline ? (
              <textarea
                id={fieldId}
                className="focus-visible:outline-foreground h-48 max-h-[45dvh] w-full resize-y rounded-md border bg-transparent p-2.5 font-mono text-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60"
                value={state.value}
                disabled={busy}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                onChange={(event) => {
                  onChange(event.target.value);
                  if (error) setError(null);
                }}
              />
            ) : (
              <Input
                id={fieldId}
                autoFocus
                value={state?.value ?? ""}
                placeholder={state?.placeholder}
                disabled={busy}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                onChange={(event) => {
                  onChange(event.target.value);
                  if (error) setError(null);
                }}
              />
            )}
            {error && (
              <p
                id={errorId}
                role="alert"
                className="text-foreground flex items-start gap-1.5 text-sm"
              >
                <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span className="min-w-0 break-words">{error}</span>
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              {labels.cancel}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />}
              {state?.confirmLabel ?? labels.confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
