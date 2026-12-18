import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Check, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { ccsImportPreview, ccsImportSave, ccsPickImportFile } from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { APP_DISPLAY } from "./app-meta";
import type { AppId, ImportedProvider, ImportSource } from "@/commands/services/ccs/types";

interface ProviderImportDialogProps {
  app: AppId;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported: () => void;
}

const SOURCES: ImportSource[] = ["live", "ccswitch", "json"];

interface SourceAttempt {
  source: ImportSource;
  path?: string;
}

const COLUMN_GRID =
  "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 @md:grid-cols-[auto_minmax(0,1fr)_minmax(0,12rem)_5.5rem]";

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
  const hasSnapshotRef = useRef(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failedAttempt, setFailedAttempt] = useState<SourceAttempt | null>(null);
  const [pendingFile, setPendingFile] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const savingRef = useRef(false);
  const selectAllRef = useRef<HTMLInputElement>(null);

  const runPreview = useCallback(
    async (attempt: SourceAttempt) => {
      const requestId = ++requestRef.current;
      setLoading(true);
      setError(null);
      setSaveError(null);
      setPendingFile(false);
      try {
        const list = await ccsImportPreview(app, attempt.source, attempt.path);
        if (requestId !== requestRef.current) return;
        setSource(attempt.source);
        setProviders(list);
        setSelected(new Set(list.map((p) => p.id)));
        hasSnapshotRef.current = true;
        setFailedAttempt(null);
      } catch (previewError) {
        if (requestId !== requestRef.current) return;
        setError(String(previewError));
        setFailedAttempt(attempt);
      } finally {
        if (requestId === requestRef.current) setLoading(false);
      }
    },
    [app]
  );

  useEffect(() => {
    if (!open) return;
    setSource("live");
    setProviders([]);
    setSelected(new Set());
    hasSnapshotRef.current = false;
    setError(null);
    setFailedAttempt(null);
    setPendingFile(false);
    setSaving(false);
    setSaveError(null);
    savingRef.current = false;
    void runPreview({ source: "live" });
    return () => {
      requestRef.current += 1;
    };
  }, [open, runPreview]);

  const chooseSource = async (src: ImportSource) => {
    if (savingRef.current) return;
    setSaveError(null);
    if (src === "json") {
      let path: string | null = null;
      try {
        path = await ccsPickImportFile("json");
      } catch (pickError) {
        setError(String(pickError));
        setFailedAttempt({ source: "json" });
        return;
      }
      if (!path) {
        // Cancelling keeps the confirmed source and its selection. With no
        // confirmed preview yet, make the pending file choice explicit.
        // Invalidate any preview still in flight so a late answer for the
        // previous source cannot replace this choice (or mix its rows with the
        // pending-file placeholder).
        requestRef.current += 1;
        setLoading(false);
        if (!hasSnapshotRef.current) {
          setSource("json");
          setPendingFile(true);
          setError(null);
          setFailedAttempt(null);
        }
        return;
      }
      void runPreview({ source: "json", path });
      return;
    }
    void runPreview({ source: src });
  };

  const browse = async () => {
    if (savingRef.current) return;
    if (source === "json") {
      await chooseSource("json");
      return;
    }
    setSaveError(null);
    let path: string | null = null;
    try {
      path = await ccsPickImportFile("db");
    } catch (pickError) {
      setError(String(pickError));
      setFailedAttempt({ source });
      return;
    }
    if (path) void runPreview({ source, path });
  };

  const retryLoad = () => {
    if (loading || savingRef.current) return;
    if (pendingFile) {
      void chooseSource("json");
      return;
    }
    const attempt = failedAttempt ?? { source };
    if (attempt.source === "json" && !attempt.path) {
      void chooseSource("json");
      return;
    }
    void runPreview(attempt);
  };

  const toggle = (id: string) => {
    if (loading || savingRef.current) return;
    setSaveError(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allSelected = providers.length > 0 && selected.size === providers.length;
  const someSelected = selected.size > 0 && selected.size < providers.length;

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected;
  }, [someSelected]);

  const toggleAll = () => {
    if (loading || savingRef.current) return;
    setSaveError(null);
    setSelected(allSelected ? new Set() : new Set(providers.map((p) => p.id)));
  };

  const newCount = providers.filter((p) => p.status === "new").length;
  const updateCount = providers.length - newCount;

  const handleSave = async () => {
    if (loading || savingRef.current) return;
    const picked = providers.filter((p) => selected.has(p.id));
    if (picked.length === 0) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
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
    } catch (saveFailure) {
      setSaveError(String(saveFailure));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleOpenChange = (next: boolean) => {
    if (!next && (saving || savingRef.current)) return;
    onOpenChange(next);
  };

  const additive = APP_DISPLAY[app].additive;
  const sourceHint = additive
    ? t(
        "cc-switch.import.hintAdditive",
        "This app keeps providers side by side: every provider in the live config is imported."
      )
    : t(
        "cc-switch.import.hintSwitch",
        "This app uses one active provider: the live config is imported as a single provider."
      );

  const controlsLocked = loading || saving;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-4 overflow-hidden sm:max-w-2xl">
        <DialogHeader className="shrink-0 pr-8">
          <DialogTitle>{t("cc-switch.import.title")}</DialogTitle>
          <DialogDescription>
            {t("cc-switch.import.description", "Import providers from one of the sources below.")}
            {source === "live" && <span className="mt-1 block">{sourceHint}</span>}
          </DialogDescription>
        </DialogHeader>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {SOURCES.map((src) => (
            <button
              key={src}
              type="button"
              aria-pressed={source === src}
              disabled={saving}
              onClick={() => void chooseSource(src)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm transition-colors",
                "focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2 disabled:pointer-events-none disabled:opacity-50",
                source === src
                  ? "border-primary bg-primary text-primary-foreground"
                  : "bg-background hover:bg-accent"
              )}
            >
              {source === src && <Check className="size-3.5" aria-hidden="true" />}
              {t(`cc-switch.import.source.${src}`)}
            </button>
          ))}
          {(source === "ccswitch" || (source === "json" && !pendingFile)) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void browse()}
              disabled={saving}
            >
              {t("cc-switch.import.chooseFile", "Choose file…")}
            </Button>
          )}
        </div>

        <div className="@container min-h-0 flex-1 space-y-3 overflow-y-auto">
          {loading ? (
            <div
              role="status"
              className="text-muted-foreground flex items-center justify-center gap-2 py-10 text-center text-sm"
            >
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              {t("cc-switch.provider.loading")}
            </div>
          ) : (
            <>
              {error && (
                <div
                  role="alert"
                  className="border-border text-foreground flex items-start gap-2 rounded-lg border px-3 py-2 text-sm"
                >
                  <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <p className="break-words">
                      {t("cc-switch.import.previewFailed")} {error}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={retryLoad}
                      disabled={controlsLocked}
                    >
                      <RefreshCw className="size-3.5" aria-hidden="true" />
                      {t("cc-switch.provider.retry")}
                    </Button>
                  </div>
                </div>
              )}

              {pendingFile ? (
                <div className="border-border rounded-xl border border-dashed py-10 text-center">
                  <p className="text-muted-foreground text-sm">
                    {t("cc-switch.import.chooseFilePending")}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-3"
                    onClick={() => void chooseSource("json")}
                    disabled={saving}
                  >
                    {t("cc-switch.import.chooseFile", "Choose file…")}
                  </Button>
                </div>
              ) : providers.length === 0 ? (
                !error && (
                  <div className="border-border rounded-xl border border-dashed py-10 text-center">
                    <p className="text-muted-foreground text-sm">
                      {t("cc-switch.import.empty", "Nothing to import.")}
                    </p>
                  </div>
                )
              ) : (
                <>
                  <div className="text-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums">
                    <span className="text-muted-foreground">
                      {t("cc-switch.import.total", {
                        count: providers.length,
                        defaultValue: `Total ${providers.length}`,
                      })}
                    </span>
                    <span className="font-medium">
                      {t("cc-switch.import.new")} {newCount}
                    </span>
                    <span className="font-medium">
                      {t("cc-switch.import.update")} {updateCount}
                    </span>
                  </div>

                  <div className="border-border overflow-hidden rounded-xl border">
                    <div
                      className={cn(
                        COLUMN_GRID,
                        "bg-muted/50 border-border sticky top-0 z-10 border-b px-3 py-2 text-xs font-medium"
                      )}
                    >
                      <input
                        ref={selectAllRef}
                        type="checkbox"
                        checked={allSelected}
                        onChange={toggleAll}
                        disabled={controlsLocked}
                        aria-label={t("cc-switch.import.selectAll", "Select all")}
                        aria-checked={someSelected ? "mixed" : allSelected}
                        className="accent-primary focus-visible:outline-foreground size-4 shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed"
                      />
                      <span className="min-w-0">{t("cc-switch.provider.name")}</span>
                      <span className="hidden min-w-0 @md:block">ID</span>
                      <span className="justify-self-end text-right">
                        {t("cc-switch.import.status", "Status")}
                      </span>
                    </div>
                    <div className="divide-border divide-y">
                      {providers.map((p) => {
                        const checked = selected.has(p.id);
                        return (
                          <label
                            key={p.id}
                            className={cn(
                              COLUMN_GRID,
                              "hover:bg-accent/40 cursor-pointer px-3 py-2",
                              "focus-within:outline-foreground focus-within:outline-2 focus-within:-outline-offset-2",
                              checked && "bg-accent/40"
                            )}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggle(p.id)}
                              disabled={controlsLocked}
                              className="accent-primary focus-visible:outline-foreground size-4 shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed"
                            />
                            <span className="min-w-0">
                              <span className="block text-sm break-words" title={p.name}>
                                {p.name}
                              </span>
                              <span
                                tabIndex={0}
                                title={p.id}
                                className="text-muted-foreground mt-0.5 block font-mono text-xs break-all @md:hidden"
                              >
                                {p.id}
                              </span>
                            </span>
                            <span
                              tabIndex={0}
                              title={p.id}
                              className="text-muted-foreground hidden min-w-0 font-mono text-xs break-all @md:block"
                            >
                              {p.id}
                            </span>
                            <span className="justify-self-end text-right">
                              <Badge
                                variant={p.status === "new" ? "secondary" : "outline"}
                                className="rounded-full text-xs font-normal"
                              >
                                {p.status === "new"
                                  ? t("cc-switch.import.new")
                                  : t("cc-switch.import.update")}
                              </Badge>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}
            </>
          )}
        </div>

        <DialogFooter className="shrink-0">
          <div className="mr-auto flex min-w-0 flex-col gap-1 self-center text-xs">
            <span className="text-muted-foreground tabular-nums">
              {t("cc-switch.import.selectedOfTotal", {
                selected: selected.size,
                total: providers.length,
                defaultValue: `${selected.size} of ${providers.length} selected`,
              })}
            </span>
            {saveError && (
              <p role="alert" className="text-foreground flex items-start gap-1.5">
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">
                  {t("cc-switch.import.saveFailed")} {saveError}
                </span>
              </p>
            )}
          </div>
          <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={saving}>
            {t("cc-switch.provider.cancel")}
          </Button>
          <Button onClick={handleSave} disabled={controlsLocked || selected.size === 0}>
            {saving && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            {saving ? t("cc-switch.import.saving") : t("cc-switch.import.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
