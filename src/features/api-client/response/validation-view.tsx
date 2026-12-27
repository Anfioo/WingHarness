import type { ReactNode } from "react";
import { CheckCircle2, XCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import type { ValidationResult } from "@/lib/api-core/response-definition";

export interface ValidationViewProps {
  /** Validator output, or `null` when there is no schema to validate against. */
  result: ValidationResult | null;
  /** Whether the matched response definition declares a non-empty schema. */
  hasSchema: boolean;
}

/**
 * The validation result panel shown while the "Validate response" switch is on:
 * a passed/failed badge, the mismatch count and one row per field-path issue.
 * Validator messages are mapped back to the localized validation strings.
 */
export function ValidationView({ result, hasSchema }: ValidationViewProps): ReactNode {
  const { t } = useTranslation("translation", { keyPrefix: "apiClient.validation" });

  if (!hasSchema || result === null) {
    return (
      <div className="border-border bg-muted/20 text-muted-foreground shrink-0 border-b px-3 py-1.5 text-[11px]">
        {t("noSchema")}
      </div>
    );
  }

  const localize = (message: string): string => {
    if (message.startsWith("Invalid JSON body")) return t("invalidJson");
    if (message === "Required field is missing") return t("missing");
    const typeMatch = /^Expected (.+), got (.+)$/.exec(message);
    if (typeMatch) return t("typeMismatch", { expected: typeMatch[1], actual: typeMatch[2] });
    const enumMatch = /^Value must be one of (.+)$/.exec(message);
    if (enumMatch) return t("enumMismatch", { values: enumMatch[1] });
    return message;
  };

  const okay = result.ok;

  return (
    <div className="border-border bg-muted/20 flex max-h-48 shrink-0 flex-col gap-1 overflow-auto border-b px-3 py-1.5">
      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        <Badge
          variant="outline"
          className={
            okay
              ? "gap-1 border-emerald-500/40 text-[10px] text-emerald-600 dark:text-emerald-400"
              : "gap-1 border-red-500/40 text-[10px] text-red-600 dark:text-red-400"
          }
        >
          {okay ? (
            <CheckCircle2 className="size-3" aria-hidden />
          ) : (
            <XCircle className="size-3" aria-hidden />
          )}
          {okay ? t("passed") : t("failed")}
        </Badge>
        {okay ? null : (
          <span className="text-muted-foreground">
            {t("issues", { count: result.errors.length })}
          </span>
        )}
      </div>
      {okay ? null : (
        <ul className="flex flex-col gap-0.5">
          {result.errors.map((issue, index) => (
            <li key={`${issue.path}-${index}`} className="flex items-start gap-2 text-[11px]">
              <span className="text-muted-foreground shrink-0 font-mono" title={t("path")}>
                {issue.path}
              </span>
              <span className="min-w-0 break-words">{localize(issue.message)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default ValidationView;
