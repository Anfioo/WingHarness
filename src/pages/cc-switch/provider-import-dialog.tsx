import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ccsImportPreview, ccsImportSave, ccsPickImportFile } from "@/commands";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import type { AppId, ImportedProvider, ImportSource } from "@/commands/services/ccs/types";

interface ProviderImportDialogProps {
  app: AppId;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported: () => void;
}

const SOURCES: ImportSource[] = ["live", "ccswitch", "json"];

/**
 * Apps whose live config holds many providers side by side. Mirrors
 * `AppMeta.additive` in `ccs/app_type.rs`; kept here because `APP_DISPLAY` does
 * not expose the flag yet (see the inbox coordination note).
 */
const ADDITIVE_APPS: ReadonlySet<AppId> = new Set<AppId>([
  "opencode",
  "openclaw",
  "hermes",
  "pi",
  "mcode",
  "kimi",
  "dsh",
  "omp",
  "copilot",
  "workbuddy",
  "codebuddy",
  "zcode",
  "qoder",
]);

export function ProviderImportDialog({
  app,
  open,
  onOpenChange,
  onImported,
}: ProviderImportDialogProps) {
  const { t } = useAppTranslation();
  const [source, setSource] = useState<ImportSource>("live");
  const [providers, setProviders] = useState<ImportedProvider[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(
    async (src: ImportSource, path?: string) => {
      setLoading(true);
      try {
        const list = await ccsImportPreview(app, src, path);
        setProviders(list);
        setSelected(new Set(list.map((p) => p.id)));
      } catch (error) {
        toast.error(String(error));
        setProviders([]);
        setSelected(new Set());
      } finally {
        setLoading(false);
      }
    },
    [app]
  );

  useEffect(() => {
    if (open) {
      setSource("live");
      void load("live");
    }
  }, [open, load]);

  // A JSON file needs a path first; the cc-switch database may also be browsed
  // when the default path is missing.
  const chooseSource = async (src: ImportSource) => {
    setSource(src);
    if (src === "json") {
      const path = await ccsPickImportFile("json");
      if (path) void load("json", path);
      return;
    }
    void load(src);
  };

  const browse = async () => {
    const path = await ccsPickImportFile(source === "json" ? "json" : "db");
    if (path) void load(source, path);
  };

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allSelected = providers.length > 0 && selected.size === providers.length;
  const toggleAll = () =>
    setSelected(allSelected ? new Set() : new Set(providers.map((p) => p.id)));

  const newCount = providers.filter((p) => p.status === "new").length;
  const updateCount = providers.length - newCount;

  const handleSave = async () => {
    const picked = providers.filter((p) => selected.has(p.id));
    if (picked.length === 0) return;
    setSaving(true);
    try {
      const n = await ccsImportSave(app, picked);
      toast.success(
        t("cc-switch.import.saved", {
          count: n,
          defaultValue: `Imported ${n} providers`,
        })
      );
      onImported();
      onOpenChange(false);
    } catch (error) {
      toast.error(String(error));
    } finally {
      setSaving(false);
    }
  };

  const additive = ADDITIVE_APPS.has(app);
  const sourceHint = additive
    ? t(
        "cc-switch.import.hintAdditive",
        "This app keeps providers side by side: every provider in the live config is imported."
      )
    : t(
        "cc-switch.import.hintSwitch",
        "This app uses one active provider: the live config is imported as a single provider."
      );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("cc-switch.import.title")}</DialogTitle>
          <DialogDescription>
            {t("cc-switch.import.description", "Import providers from one of the sources below.")}
            <span className="mt-1 block">{sourceHint}</span>
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          {SOURCES.map((src) => (
            <button
              key={src}
              type="button"
              onClick={() => void chooseSource(src)}
              className={cn(
                "rounded-md border px-3 py-1.5 text-sm transition-colors",
                source === src
                  ? "border-primary bg-primary text-primary-foreground"
                  : "bg-card hover:bg-accent"
              )}
            >
              {t(`cc-switch.import.source.${src}`)}
            </button>
          ))}
          {(source === "ccswitch" || source === "json") && (
            <Button type="button" variant="outline" size="sm" onClick={() => void browse()}>
              {t("cc-switch.import.chooseFile", "Choose file…")}
            </Button>
          )}
        </div>

        {loading ? (
          <div className="text-muted-foreground py-10 text-center text-sm">
            {t("cc-switch.provider.loading")}
          </div>
        ) : providers.length === 0 ? (
          <div className="border-card rounded-xl border border-dashed py-10 text-center">
            <p className="text-muted-foreground text-sm">
              {t("cc-switch.import.empty", "Nothing to import.")}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="text-muted-foreground flex items-center gap-3 text-xs">
              <span>{providers.length}</span>
              <span className="text-emerald-600 dark:text-emerald-400">
                {t("cc-switch.import.new")} {newCount}
              </span>
              <span className="text-amber-600 dark:text-amber-400">
                {t("cc-switch.import.update")} {updateCount}
              </span>
            </div>

            <div className="border-card divide-border overflow-hidden rounded-xl border">
              <div className="bg-muted/50 flex items-center gap-3 px-3 py-2 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleAll}
                  aria-label={t("cc-switch.import.selectAll", "Select all")}
                  className="accent-primary size-4"
                />
                <span className="flex-1">{t("cc-switch.provider.name")}</span>
                <span className="w-40 shrink-0 truncate">ID</span>
                <span className="w-16 shrink-0 text-right">
                  {t("cc-switch.import.status", "Status")}
                </span>
              </div>
              <div className="divide-border max-h-[45vh] divide-y overflow-y-auto">
                {providers.map((p) => (
                  <label
                    key={p.id}
                    className="hover:bg-accent/40 flex cursor-pointer items-center gap-3 px-3 py-2"
                  >
                    <input
                      type="checkbox"
                      checked={selected.has(p.id)}
                      onChange={() => toggle(p.id)}
                      className="accent-primary size-4"
                    />
                    <span className="flex-1 truncate text-sm">{p.name}</span>
                    <span className="text-muted-foreground w-40 shrink-0 truncate font-mono text-xs">
                      {p.id}
                    </span>
                    <span className="w-16 shrink-0 text-right">
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-xs",
                          p.status === "new"
                            ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                            : "bg-amber-500/10 text-amber-600 dark:text-amber-400"
                        )}
                      >
                        {p.status === "new"
                          ? t("cc-switch.import.new")
                          : t("cc-switch.import.update")}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
          </div>
        )}

        <DialogFooter>
          <span className="text-muted-foreground mr-auto self-center text-xs">
            {t("cc-switch.import.selected", {
              count: selected.size,
              defaultValue: `${selected.size} selected`,
            })}
          </span>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t("cc-switch.provider.cancel")}
          </Button>
          <Button onClick={handleSave} disabled={saving || selected.size === 0}>
            {t("cc-switch.import.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
