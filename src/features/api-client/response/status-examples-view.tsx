import type { ReactNode } from "react";
import { CheckCircle2, FileText, XCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { responseForStatus } from "@/lib/api-core/response-definition";
import { refName } from "@/lib/api-core/schema-view";
import type { ApiResponse } from "@/lib/api-core/types";
import { cn } from "@/lib/utils";

/**
 * The read-only documented response bar under the live status line. It shows
 * the response definition (name, description, content type, model reference and
 * example count) that matches the live status code, or a hint pointing at the
 * request editor's Responses tab when the document declares none.
 */
export function ResponseDefinitionBar({
  responses,
  status,
}: {
  responses: ApiResponse[];
  status: number;
}): ReactNode {
  const { t } = useTranslation("translation", { keyPrefix: "apiClient.responses" });
  const { t: tSchemas } = useTranslation("translation", { keyPrefix: "apiClient.schemas" });

  if (responses.length === 0) {
    return (
      <div className="border-border text-muted-foreground flex shrink-0 items-center gap-1.5 border-b px-3 py-1 text-[11px]">
        <FileText className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 break-words">
          {t("empty")} {t("addHint")}
        </span>
      </div>
    );
  }

  const definition = responseForStatus(responses, String(status));
  if (!definition) {
    return (
      <div className="border-border text-muted-foreground flex shrink-0 items-center gap-1.5 border-b px-3 py-1 text-[11px]">
        <FileText className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 break-words">{t("notDeclared", { status })}</span>
      </div>
    );
  }

  const success = /^2\d\d$/.test(definition.status);
  const ref = typeof definition.schema.$ref === "string" ? refName(definition.schema.$ref) : "";
  const tone = success
    ? "text-emerald-600 dark:text-emerald-400"
    : "text-red-600 dark:text-red-400";

  return (
    <div className="border-border bg-muted/30 flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 border-b px-3 py-1 text-[11px]">
      <span className="text-muted-foreground font-semibold tracking-wide uppercase">
        {t("title")}
      </span>
      <span className={cn("inline-flex shrink-0 items-center gap-1 font-mono font-medium", tone)}>
        {success ? (
          <CheckCircle2 className="size-3 shrink-0" aria-hidden />
        ) : (
          <XCircle className="size-3 shrink-0" aria-hidden />
        )}
        {definition.status}
      </span>
      {definition.name ? (
        <span className="text-foreground min-w-0 truncate">{definition.name}</span>
      ) : null}
      {definition.description ? (
        <span className="text-muted-foreground min-w-0 truncate" title={definition.description}>
          {definition.description}
        </span>
      ) : null}
      {definition.contentType ? (
        <Badge variant="outline" className="font-mono text-[10px] font-normal">
          {definition.contentType}
        </Badge>
      ) : null}
      {ref ? (
        <Badge variant="outline" className="gap-1 text-[10px] font-normal">
          <span>{tSchemas("model")}</span>
          <span className="font-mono">{ref}</span>
        </Badge>
      ) : null}
      {definition.examples.length > 0 ? (
        <span className="text-muted-foreground shrink-0">
          {t("examples")} · {definition.examples.length}
        </span>
      ) : null}
    </div>
  );
}

export default ResponseDefinitionBar;
