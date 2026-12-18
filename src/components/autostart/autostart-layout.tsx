// Presentational building blocks shared by the startup section: a titled
// group, a label/control row and the badge for a run-result status.

import type { ReactNode } from "react";
import { CircleCheck, CircleMinus, CircleX } from "lucide-react";
import type { AutostartEntryStatus } from "@/commands";
import { Badge } from "@/components/ui/badge";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

type AutostartGroupProps = {
  title: string;
  description?: string;
  children: ReactNode;
};

/** A titled block inside the partition, separated by a rule like the other sections. */
export function AutostartGroup({ title, description, children }: AutostartGroupProps) {
  return (
    <section className="border-border space-y-4 border-t pt-4">
      <div>
        <h3 className="text-sm font-medium">{title}</h3>
        {description && <p className="text-muted-foreground mt-0.5 text-xs">{description}</p>}
      </div>
      {children}
    </section>
  );
}

type AutostartFieldProps = {
  label: string;
  hint?: string;
  /** Icon shown before the label, for the module rows. */
  icon?: ReactNode;
  /** The control on the right; omit it for a plain heading. */
  control?: ReactNode;
  /** Extra content under the hint, such as an unavailable reason. */
  children?: ReactNode;
};

/** One label, its explanation, and the control that changes it. */
export function AutostartField({ label, hint, icon, control, children }: AutostartFieldProps) {
  return (
    <div
      className={cn(
        "grid items-start gap-x-3 gap-y-1",
        icon
          ? control
            ? "grid-cols-[1rem_minmax(0,1fr)_auto]"
            : "grid-cols-[1rem_minmax(0,1fr)]"
          : control
            ? "grid-cols-[minmax(0,1fr)_auto]"
            : "grid-cols-1"
      )}
    >
      {icon && <span className="flex h-5 items-center justify-center">{icon}</span>}
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm leading-5 font-medium">{label}</p>
        {hint && <p className="text-muted-foreground text-xs break-words">{hint}</p>}
        {children}
      </div>
      {control && <div className="flex h-5 items-center">{control}</div>}
    </div>
  );
}

const STATUS_STYLE: Record<AutostartEntryStatus, { icon: typeof CircleCheck; className: string }> =
  {
    started: { icon: CircleCheck, className: "text-emerald-700 dark:text-emerald-400" },
    skipped: { icon: CircleMinus, className: "text-muted-foreground" },
    failed: { icon: CircleX, className: "text-foreground" },
  };

/** The icon and translated label for one run-result status. */
export function AutostartStatusBadge({ status }: { status: AutostartEntryStatus }) {
  const { t } = useAppTranslation();
  const { icon: Icon, className } = STATUS_STYLE[status];

  return (
    <Badge variant="outline" className={cn("gap-1", className)}>
      <Icon />
      {t(`autostart.status.${status}`)}
    </Badge>
  );
}
