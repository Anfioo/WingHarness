import { useState, type ReactNode } from "react";
import { Database, Layers3 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmptyPane } from "@/components/api-client/empty-pane";
import { CodeletView } from "@/components/codelet-view";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyButton } from "@/features/api-client/response/copy-button";
import { useApiClient } from "@/features/api-client/store";
import { schemaExample, schemaFields } from "@/lib/api-core/schema-view";
import { cn } from "@/lib/utils";

/**
 * The Data Models tab: lists the named schemas imported from an OpenAPI 3.x or
 * Swagger 2.0 document and shows their fields and a representative JSON example.
 * Imported models live on the workspace tree, so they survive save/reload.
 */
export function SchemaPane(): ReactNode {
  const { t } = useTranslation("translation", { keyPrefix: "apiClient.schemas" });
  const tree = useApiClient((state) => state.tree);
  const models = tree?.schemas ?? [];
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState("fields");

  const active = models.find((item) => item.name === selected) ?? models[0] ?? null;
  const fields = active ? schemaFields(active, models) : [];
  const example = active ? schemaExample(active, models) : "";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-border flex h-9 shrink-0 items-center gap-2 border-b px-3">
        <span className="text-muted-foreground truncate text-[11px] font-semibold tracking-wide uppercase">
          {t("title")}
        </span>
        <span className="text-muted-foreground text-[11px] tabular-nums">{models.length}</span>
      </div>

      {models.length === 0 ? (
        <EmptyPane
          icon={<Layers3 className="size-5" />}
          title={t("empty")}
          description=""
          className="flex-1"
        />
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="border-border min-w-0 flex-1 overflow-auto px-2 py-2">
            {models.map((model) => {
              const isActive = active?.name === model.name;
              return (
                <Button
                  key={model.name}
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-pressed={isActive}
                  onClick={() => setSelected(model.name)}
                  className={cn(
                    "mb-0.5 w-full justify-start gap-2 font-mono text-xs",
                    isActive && "bg-muted text-foreground"
                  )}
                >
                  <Database className="size-3.5 shrink-0" />
                  <span className="truncate">{model.name}</span>
                </Button>
              );
            })}
          </div>

          <div className="border-border min-w-0 flex-1 border-l">
            {active ? (
              <Tabs
                value={tab}
                onValueChange={setTab}
                className="flex h-full min-h-0 flex-col gap-0"
              >
                <div className="flex shrink-0 items-center justify-between gap-2 px-2 pt-2">
                  <div className="min-w-0 overflow-x-auto">
                    <TabsList className="page-tabs h-8 w-max">
                      <TabsTrigger value="fields">{t("fields")}</TabsTrigger>
                      <TabsTrigger value="example">{t("model")}</TabsTrigger>
                    </TabsList>
                  </div>
                  {tab === "example" ? <CopyButton text={example} label={t("model")} /> : null}
                </div>

                <TabsContent value="fields" className="mt-2 min-h-0 flex-1 overflow-auto px-3 pb-3">
                  <div className="text-muted-foreground grid grid-cols-[minmax(0,0.4fr)_minmax(0,0.3fr)_minmax(0,0.3fr)] gap-x-2 border-b pb-1.5 text-[10px] font-semibold tracking-wide uppercase">
                    <span>{t("fields")}</span>
                    <span>{t("type")}</span>
                    <span>{t("required")}</span>
                  </div>
                  {fields.length === 0 ? (
                    <p className="text-muted-foreground px-1 py-2 text-[11px]">{t("empty")}</p>
                  ) : (
                    fields.map((field) => (
                      <div
                        key={field.name}
                        title={field.description || undefined}
                        className="border-border/50 grid grid-cols-[minmax(0,0.4fr)_minmax(0,0.3fr)_minmax(0,0.3fr)] gap-x-2 border-b py-1 font-mono text-xs"
                      >
                        <span className="truncate">{field.name}</span>
                        <span className="text-muted-foreground truncate">{field.type}</span>
                        <span className="text-muted-foreground">
                          {field.required ? t("yes") : "—"}
                        </span>
                      </div>
                    ))
                  )}
                </TabsContent>

                <TabsContent
                  value="example"
                  className="mt-2 min-h-0 flex-1 overflow-hidden px-3 pb-3"
                >
                  <CodeletView value={example} language="json" ariaLabel={t("model")} />
                </TabsContent>
              </Tabs>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
