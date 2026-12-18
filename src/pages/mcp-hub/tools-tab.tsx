import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Loader2, Search, X } from "lucide-react";
import { toast } from "sonner";
import { mcphubListTools, mcphubSetToolEnabled, type ToolView } from "@/commands";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { InlineError, Switch } from "./ui-bits";

export function ToolsTab() {
  const { t } = useAppTranslation();
  const tableId = useId();
  const [tools, setTools] = useState<ToolView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const searchRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await mcphubListTools();
      setTools(list);
      setLoadError(false);
    } catch (error) {
      console.error("mcphub list tools:", error);
      setLoadError(true);
    } finally {
      setLoading(false);
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter(
      (tool) => tool.name.toLowerCase().includes(q) || tool.description.toLowerCase().includes(q)
    );
  }, [tools, query]);

  const grouped = useMemo(() => {
    const map = new Map<string, ToolView[]>();
    for (const tool of filtered) {
      const list = map.get(tool.server) ?? [];
      list.push(tool);
      map.set(tool.server, list);
    }
    return Array.from(map.entries());
  }, [filtered]);

  const clearFilter = () => {
    setQuery("");
    searchRef.current?.focus();
  };

  const handleToggle = async (tool: ToolView, next: boolean) => {
    try {
      await mcphubSetToolEnabled(tool.server, tool.name, next);
      setTools((prev) =>
        prev.map((t) =>
          t.server === tool.server && t.name === tool.name ? { ...t, enabled: next } : t
        )
      );
    } catch (error) {
      console.error("mcphub set tool enabled:", error);
      toast.error(t("mcphub.tools.toggleFailed"));
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="relative">
        <Search
          className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
          aria-hidden
        />
        <Input
          ref={searchRef}
          className="pr-9 pl-8"
          aria-label={t("mcphub.tools.searchPlaceholder")}
          placeholder={t("mcphub.tools.searchPlaceholder")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <button
            type="button"
            aria-label={t("mcphub.tools.clearFilter")}
            onClick={clearFilter}
            className="text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-foreground absolute top-1/2 right-1.5 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        )}
      </div>

      {!loaded && loading ? (
        <div className="flex h-32 items-center justify-center gap-2 text-sm">
          <Loader2 className="size-4 animate-spin" />
          {t("mcphub.loading")}
        </div>
      ) : loadError && tools.length === 0 ? (
        <InlineError
          message={t("mcphub.tools.loadFailed")}
          onRetry={() => void load()}
          retrying={loading}
        />
      ) : (
        <>
          {loadError && (
            <InlineError
              message={t("mcphub.tools.loadFailed")}
              detail={t("mcphub.staleHint")}
              onRetry={() => void load()}
              retrying={loading}
            />
          )}
          {grouped.length === 0 ? (
            tools.length === 0 ? (
              <div className="border-border/60 rounded-lg border border-dashed p-8 text-center text-sm">
                <p className="text-muted-foreground">{t("mcphub.tools.empty")}</p>
              </div>
            ) : (
              <div className="border-border/60 flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center text-sm">
                <p className="text-muted-foreground">
                  {t("mcphub.tools.noMatch", { query: query.trim() })}
                </p>
                <Button variant="outline" size="sm" onClick={clearFilter}>
                  {t("mcphub.tools.clearFilter")}
                </Button>
              </div>
            )
          ) : (
            <div className="flex flex-col gap-2">
              {grouped.map(([server, list], groupIndex) => {
                const isCollapsed = !!collapsed[server];
                const panelId = `${tableId}-panel-${groupIndex}`;
                return (
                  <div key={server} className="border-border overflow-hidden rounded-lg border">
                    <button
                      type="button"
                      aria-expanded={!isCollapsed}
                      aria-controls={isCollapsed ? undefined : panelId}
                      onClick={() => setCollapsed((c) => ({ ...c, [server]: !c[server] }))}
                      className="bg-muted/40 hover:bg-muted/60 focus-visible:outline-foreground flex w-full items-center gap-2 px-3 py-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-offset-[-2px]"
                    >
                      <ChevronDown
                        className={cn(
                          "size-4 shrink-0 transition-transform",
                          isCollapsed && "-rotate-90"
                        )}
                        aria-hidden
                      />
                      <span className="min-w-0 font-medium break-all">{server}</span>
                      <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                        ({list.length})
                      </span>
                    </button>
                    {!isCollapsed && (
                      <div id={panelId} className="divide-border divide-y">
                        {list.map((tool, toolIndex) => {
                          const toolNameId = `${panelId}-tool-${toolIndex}-name`;
                          const purposeId = `${panelId}-tool-${toolIndex}-purpose`;
                          return (
                            <div
                              key={`${tool.server}/${tool.name}`}
                              className="hover:bg-muted/30 focus-within:bg-muted/30 flex items-start gap-3 px-3 py-2"
                            >
                              <div className="min-w-0 flex-1">
                                <div
                                  id={toolNameId}
                                  className="font-mono text-sm font-medium break-all"
                                >
                                  {tool.name}
                                </div>
                                {tool.description && (
                                  <details className="mt-0.5 text-xs">
                                    <summary className="text-muted-foreground focus-visible:outline-foreground cursor-pointer list-none rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
                                      <span className="inline-flex items-start gap-1">
                                        <ChevronRight
                                          className="mt-0.5 size-3 shrink-0 transition-transform [details[open]_&]:rotate-90"
                                          aria-hidden
                                        />
                                        <span className="min-w-0">
                                          <span className="sr-only">
                                            {t("mcphub.tools.description")}:{" "}
                                          </span>
                                          <span className="line-clamp-1 break-words [details[open]_&]:line-clamp-none">
                                            {tool.description}
                                          </span>
                                        </span>
                                      </span>
                                    </summary>
                                  </details>
                                )}
                              </div>
                              <div className="flex shrink-0 items-center gap-2">
                                <span id={purposeId} className="sr-only">
                                  {t("mcphub.tools.togglePurpose", { server: tool.server })}
                                </span>
                                <span className="text-muted-foreground hidden text-xs sm:inline">
                                  {tool.enabled
                                    ? t("mcphub.tools.enabled")
                                    : t("mcphub.tools.disabled")}
                                </span>
                                <Switch
                                  checked={tool.enabled}
                                  onChange={(next) => void handleToggle(tool, next)}
                                  aria-labelledby={`${toolNameId} ${purposeId}`}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
