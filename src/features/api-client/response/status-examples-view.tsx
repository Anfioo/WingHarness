import type { ReactNode } from "react";
import { CheckCircle2, XCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import type { ApiResponseExample } from "@/lib/api-core/types";

/**
 * Documented success / failure response chips from an imported OpenAPI or
 * Swagger document. Selecting a status shows that example in the response body
 * area; the live response stays visible in the status line above.
 */
export function StatusExamplesView({
  examples,
  selected,
  onSelect,
}: {
  examples: ApiResponseExample[];
  selected: ApiResponseExample | null;
  onSelect: (status: string | null) => void;
}): ReactNode {
  const { t } = useTranslation("translation", { keyPrefix: "apiClient.response" });
  if (examples.length === 0) return null;

  return (
    <div className="border-border bg-muted/30 flex shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-1.5">
      <span className="text-muted-foreground text-[10px] font-semibold tracking-wide uppercase">
        {t("examples.label")}
      </span>
      {examples.map((example) => {
        const active = selected?.status === example.status;
        return (
          <button
            key={example.status}
            type="button"
            aria-pressed={active}
            title={example.description || undefined}
            onClick={() => onSelect(active ? null : example.status)}
            className={cn(
              "focus-visible:outline-foreground inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-1",
              active
                ? "border-foreground/40 bg-background text-foreground"
                : "text-muted-foreground hover:bg-background/60 hover:text-foreground border-transparent",
              example.success
                ? active
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-emerald-600/80 dark:text-emerald-400/80"
                : active
                  ? "text-red-600 dark:text-red-400"
                  : "text-red-600/80 dark:text-red-400/80"
            )}
          >
            {example.success ? (
              <CheckCircle2 className="size-3 shrink-0" aria-hidden />
            ) : (
              <XCircle className="size-3 shrink-0" aria-hidden />
            )}
            {example.status}
          </button>
        );
      })}
    </div>
  );
}
