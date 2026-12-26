import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Layers3 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmptyPane } from "@/components/api-client/empty-pane";
import { CodeletView } from "@/components/codelet-view";
import { CopyButton } from "@/features/api-client/response/copy-button";
import { useApiClient } from "@/features/api-client/store";
import { schemaExample, schemaFields } from "@/lib/api-core/schema-view";
import { cn } from "@/lib/utils";

/**
 * The Data Models view: lists the named schemas imported from an OpenAPI 3.x or
 * Swagger 2.0 document and shows their fields and a representative JSON example.
 * `embedded` renders the compact version inside the left sidebar, like Apifox's
 * "数据模型" section; without it the pane keeps its own header and is standalone.
 */
export function SchemaPane({ embedded = false }: { embedded?: boolean }): ReactNode {
  const { t } = useTranslation("translation", { keyPrefix: "apiClient.schemas" });
  const tree = useApiClient((state) => state.tree);
  const models = tree?.schemas ?? [];
  const [expanded, setExpanded] = useState<string | null>(null);
  const [tab, setTab] = useState<"fields" | "example">("fields");

  const active = models.find((item) => item.name === expanded) ?? null;
  const fields = active ? schemaFields(active, models) : [];
  const example = active ? schemaExample(active, models) : "";

  if (models.length === 0) {
    return (
      <div className={cn("flex min-h-0 flex-col", embedded && "flex-1")}>
        <EmptyPane
          icon={<Layers3 className="size-5" />}
          title={t("empty")}
          description=""
          className="flex-1"
        />
      </div>
    );
  }

  return (
    <div className={cn("flex min-h-0 flex-col", embedded ? "flex-1 overflow-auto" : "h-full")}>
      {embedded ? null : (
        <div className="border-border flex h-9 shrink-0 items-center gap-2 border-b px-3">
          <span className="text-muted-foreground truncate text-[11px] font-semibold tracking-wide uppercase">
            {t("title")}
          </span>
          <span className="text-muted-foreground text-[11px] tabular-nums">{models.length}</span>
        </div>
      )}

      <div className={cn("flex flex-col py-1", !embedded && "min-h-0 flex-1 overflow-auto")}>
        {models.map((model) => {
          const isOpen = active?.name === model.name;
          const Chevron = isOpen ? ChevronDown : ChevronRight;
          return (
            <div key={model.name} className="flex flex-col">
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setExpanded(isOpen ? null : model.name)}
                className={cn(
                  "focus-visible:outline-foreground flex h-7 min-w-0 items-center gap-1.5 rounded pr-2 text-left text-xs outline-none focus-visible:outline-2 focus-visible:-outline-offset-2",
                  isOpen ? "bg-accent text-accent-foreground" : "hover:bg-accent/50"
                )}
              >
                <span
                  aria-hidden
                  style={{ paddingLeft: 6 }}
                  className="text-muted-foreground flex size-4 shrink-0 items-center justify-center"
                >
                  <Chevron className="size-3.5" />
                </span>
                <span className="truncate font-mono">{model.name}</span>
              </button>

              {isOpen ? (
                <div className="border-border/60 ml-3 border-l pl-2">
                  <div className="flex items-center gap-1 py-1">
                    <button
                      type="button"
                      aria-pressed={tab === "fields"}
                      onClick={() => setTab("fields")}
                      className={cn(
                        "rounded px-1.5 py-0.5 text-[10px]",
                        tab === "fields"
                          ? "bg-muted text-foreground font-medium"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {t("fields")}
                    </button>
                    <button
                      type="button"
                      aria-pressed={tab === "example"}
                      onClick={() => setTab("example")}
                      className={cn(
                        "rounded px-1.5 py-0.5 text-[10px]",
                        tab === "example"
                          ? "bg-muted text-foreground font-medium"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {t("model")}
                    </button>
                    {tab === "example" ? <CopyButton text={example} label={t("model")} /> : null}
                  </div>

                  {tab === "fields" ? (
                    <div className="pb-1">
                      {fields.length === 0 ? (
                        <p className="text-muted-foreground px-1 py-1 text-[11px]">{t("empty")}</p>
                      ) : (
                        fields.map((field) => (
                          <div
                            key={field.name}
                            title={field.description || undefined}
                            className="flex items-center gap-1.5 py-0.5 font-mono text-[11px]"
                          >
                            <span className="min-w-0 flex-1 truncate">{field.name}</span>
                            <span className="text-muted-foreground shrink-0 truncate text-[10px]">
                              {field.type}
                            </span>
                            <span className="text-muted-foreground w-4 shrink-0 text-center text-[10px]">
                              {field.required ? t("yes") : "—"}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  ) : (
                    <div className="h-48 pb-2">
                      <CodeletView value={example} language="json" ariaLabel={t("model")} />
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
