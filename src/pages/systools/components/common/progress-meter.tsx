import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";

type ProgressMeterProps = {
  /** Localized name of what is progressing. */
  label: string;
  /** 0–100 when the total is known; null while the amount is unknown. */
  percent: number | null;
  /** Spoken value when known, e.g. "42%" or "12 of 30 steps". */
  valueText?: string;
  className?: string;
};

/**
 * Accessible wrapper around the visual Progress primitive. The generated
 * Progress drops `value` before handing it to Radix, so its progressbar never
 * carries a value; this wrapper owns the semantics and hides the inner bar
 * from assistive tech to avoid a second unnamed progressbar.
 */
export function ProgressMeter({ label, percent, valueText, className }: ProgressMeterProps) {
  const determinate = percent !== null;
  const clamped = determinate ? Math.min(100, Math.max(0, percent)) : 0;

  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={determinate ? clamped : undefined}
      aria-valuetext={valueText}
      className="w-full"
    >
      <Progress
        value={clamped}
        aria-hidden="true"
        className={cn(
          className,
          !determinate && "animate-pulse motion-reduce:animate-none [.reduce-motion_&]:animate-none"
        )}
      />
    </div>
  );
}
