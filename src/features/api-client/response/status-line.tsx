import type { ReactNode } from "react";
import { AlertTriangle, Clock, Database, Link2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { formatBytes, formatDuration } from "@/lib/api-core/format";
import type { HttpResponse } from "@/lib/api-core/types";
import { cn } from "@/lib/utils";

/** Colour tone for an HTTP status: green for 2xx, amber for 3xx, red for 4xx+. */
function statusTone(status: number): string {
  if (status >= 400) return "text-foreground";
  if (status >= 300) return "text-amber-600 dark:text-amber-500";
  if (status >= 200) return "text-emerald-600 dark:text-emerald-500";
  return "text-muted-foreground";
}

/**
 * The response status line: the HTTP status and truncation state (kept together
 * and never shrunk), the elapsed duration and received body size, plus the
 * final URL. In a narrow pane the URL moves to its own second line; focusing it
 * reveals the whole address.
 */
export function StatusLine({ response }: { response: HttpResponse }): ReactNode {
  const { t } = useTranslation("translation", { keyPrefix: "apiClient.response" });
  const statusText = response.statusText.trim();
  const code = statusText === "" ? String(response.status) : `${response.status} ${statusText}`;

  return (
    <div className="border-border @container shrink-0 border-b">
      <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5">
        <span className="flex shrink-0 items-center gap-1.5">
          <span
            className={cn(
              "font-mono text-xs font-semibold whitespace-nowrap",
              statusTone(response.status)
            )}
            aria-label={t("status.label")}
          >
            {code}
          </span>
          {response.truncated ? (
            <Badge
              variant="outline"
              className="shrink-0 border-amber-500/40 text-[10px] text-amber-600 dark:text-amber-500"
              title={t("status.truncatedHint")}
            >
              <AlertTriangle />
              {t("status.truncated")}
            </Badge>
          ) : null}
        </span>
        <span className="text-muted-foreground flex shrink-0 items-center gap-1 text-xs tabular-nums">
          <Clock className="size-3.5 shrink-0" aria-hidden />
          {formatDuration(response.durationMs)}
        </span>
        <span className="text-muted-foreground flex shrink-0 items-center gap-1 text-xs tabular-nums">
          <Database className="size-3.5 shrink-0" aria-hidden />
          {formatBytes(response.sizeBytes)}
        </span>
        {response.finalUrl === "" ? null : (
          <span
            tabIndex={0}
            title={response.finalUrl}
            aria-label={t("status.finalUrl")}
            className="text-muted-foreground group focus-visible:outline-foreground order-last flex w-full min-w-0 items-center gap-1 rounded-sm text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid @[34rem]:order-none @[34rem]:w-auto @[34rem]:flex-1 @[34rem]:basis-0"
          >
            <Link2 className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate font-mono group-focus:break-all group-focus:whitespace-normal">
              {response.finalUrl}
            </span>
          </span>
        )}
      </div>
    </div>
  );
}

export default StatusLine;
