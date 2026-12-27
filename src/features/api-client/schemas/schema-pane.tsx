import { useState, type ReactNode } from "react";
import { Braces, Layers3, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { EmptyPane } from "@/components/api-client/empty-pane";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { Input } from "@/components/ui/input";
import { useApiClient } from "@/features/api-client/store";
import { cn } from "@/lib/utils";

/**
 * The Data Models list shown in the left column: one row per named schema,
 * clicking a row opens its detail tab in the main area. It never expands the
 * field table inline — that belongs to `ModelTab` in the main area.
 */
export function SchemaPane({ embedded = false }: { embedded?: boolean }): ReactNode {
  const { t } = useTranslation("translation", { keyPrefix: "apiClient.schemas" });
  const { t: tCommon } = useTranslation("translation", { keyPrefix: "apiClient.common" });
  const tree = useApiClient((state) => state.tree);
  const activeSchemaTab = useApiClient((state) => state.activeSchemaTab);
  const selectSchemaTab = useApiClient((state) => state.selectSchemaTab);
  const saveSchema = useApiClient((state) => state.saveSchema);
  const models = tree?.schemas ?? [];

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const openCreate = () => {
    setName("");
    setError(null);
    setCreateOpen(true);
  };

  const submitCreate = () => {
    const trimmed = name.trim();
    if (trimmed === "") return;
    if (models.some((model) => model.name === trimmed)) {
      setError(t("duplicateName"));
      return;
    }
    saveSchema({ name: trimmed, schema: { type: "object", properties: {} } });
    selectSchemaTab(trimmed);
    toast.success(t("saveSuccess", { name: trimmed }));
    setCreateOpen(false);
  };

  const newModelButton = (
    <Button variant="secondary" size="sm" onClick={openCreate}>
      <Plus className="size-3.5" />
      {t("add")}
    </Button>
  );

  const createDialog = (
    <Dialog open={createOpen} onOpenChange={(next) => !next && setCreateOpen(false)}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("add")}</DialogTitle>
          <DialogDescription>{t("newDescription")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <label className="text-xs font-medium" htmlFor="api-schema-name">
            {t("name")}
          </label>
          <Input
            id="api-schema-name"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") submitCreate();
            }}
            placeholder={t("namePlaceholder")}
            autoFocus
          />
          {error ? (
            <p className="text-destructive text-xs" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setCreateOpen(false)}>
            {tCommon("actions.cancel")}
          </Button>
          <Button onClick={submitCreate} disabled={name.trim() === ""}>
            {tCommon("actions.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  if (models.length === 0) {
    return (
      <div className={cn("flex min-h-0 flex-col", embedded ? "flex-1" : "h-full")}>
        <EmptyPane
          icon={<Layers3 className="size-5" />}
          title={t("empty")}
          description=""
          action={tree ? newModelButton : undefined}
          className="flex-1"
        />
        {createDialog}
      </div>
    );
  }

  return (
    <div className={cn("flex min-h-0 flex-col", embedded ? "flex-1" : "h-full")}>
      <div className="border-border flex h-8 shrink-0 items-center gap-1 border-b px-2">
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide uppercase">
          {t("list")}
        </span>
        <span className="text-muted-foreground text-[11px] tabular-nums">{models.length}</span>
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={openCreate}
          aria-label={t("add")}
          title={t("add")}
        >
          <Plus className="size-3.5" />
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-auto py-1">
        {models.map((model) => {
          const selected = activeSchemaTab === model.name;
          return (
            <button
              key={model.name}
              type="button"
              aria-pressed={selected}
              onClick={() => selectSchemaTab(model.name)}
              title={model.name}
              className={cn(
                "focus-visible:outline-foreground relative flex h-7 min-w-0 items-center gap-1.5 rounded pr-2 pl-2 text-left text-xs focus-visible:outline-2 focus-visible:outline-offset-[-2px]",
                selected ? "bg-accent text-accent-foreground" : "hover:bg-accent/50"
              )}
            >
              {selected ? (
                <span
                  aria-hidden
                  className="bg-primary absolute top-1/2 left-0 h-4 w-0.5 -translate-y-1/2 rounded-full"
                />
              ) : null}
              <Braces className="text-muted-foreground size-3.5 shrink-0" />
              <span className="truncate font-mono">{model.name}</span>
            </button>
          );
        })}
      </div>
      {createDialog}
    </div>
  );
}
