// The TCP state of a connection as a small badge. UDP rows have no state and
// render a dash instead.

import type { TcpState } from "@/commands";
import { Badge } from "@/components/ui/badge";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

const TONE: Record<TcpState, string> = {
  established: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  listen: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-400",
  synSent: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  synReceived: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  finWait1: "border-transparent bg-secondary text-secondary-foreground",
  finWait2: "border-transparent bg-secondary text-secondary-foreground",
  closeWait: "border-transparent bg-secondary text-secondary-foreground",
  closing: "border-transparent bg-secondary text-secondary-foreground",
  lastAck: "border-transparent bg-secondary text-secondary-foreground",
  timeWait: "border-transparent bg-secondary text-secondary-foreground",
  closed: "border-destructive/40 bg-destructive/10 text-red-600 dark:text-red-400",
};

export function ConnectionsStatus({
  state,
  placeholder = false,
}: {
  state: TcpState | null;
  placeholder?: boolean;
}) {
  const { t } = useAppTranslation();
  if (placeholder) {
    return (
      <Badge
        variant="outline"
        className="bg-secondary text-secondary-foreground border-transparent font-normal"
      >
        {t("taskManager.connections.state.notListening")}
      </Badge>
    );
  }
  if (state === null) return <span className="text-muted-foreground">—</span>;
  return (
    <Badge variant="outline" className={cn("font-normal", TONE[state])}>
      {t(`taskManager.connections.state.${state}`)}
    </Badge>
  );
}
