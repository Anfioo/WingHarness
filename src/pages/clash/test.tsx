import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  CheckCircle2,
  Globe,
  Loader2,
  Pencil,
  Plus,
  RotateCw,
  Trash2,
  TriangleAlert,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import {
  clashTestList,
  clashTestSave,
  clashTestUrl,
  type ClashTestResult,
  type ClashTestSite,
} from "@/commands";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { Empty, ErrorNote, IconButton, Loading, errorText } from "./shared";

type Outcome =
  | { kind: "testing" }
  | { kind: "ok"; result: ClashTestResult }
  | { kind: "failed"; message: string };

type Draft = { id: string | null; name: string; url: string };

/** The host a link points at; the whole URL when it is not a URL at all. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function newId(): string {
  return `site-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** A slow answer is still an answer; only the unreachable ones are failures. */
function delayTone(delay: number): string {
  if (delay < 500) return "text-emerald-600 dark:text-emerald-400";
  if (delay < 1000) return "text-amber-600 dark:text-amber-400";
  return "text-red-600 dark:text-red-400";
}

export function TestTab({ running }: { running: boolean | null }) {
  const { t } = useAppTranslation();
  const canTest = running === true;

  const [sites, setSites] = useState<ClashTestSite[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, Outcome>>({});
  const [testingAll, setTestingAll] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [pendingDelete, setPendingDelete] = useState<ClashTestSite | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const mounted = useRef(true);
  const draftTriggerRef = useRef<HTMLElement | null>(null);
  const deleteTriggerRef = useRef<HTMLElement | null>(null);
  const nameId = useId();
  const urlId = useId();
  const hintId = useId();
  const draftErrorId = useId();

  const load = useCallback(async () => {
    try {
      const next = await clashTestList();
      if (!mounted.current) return;
      setSites(next);
      setLoaded(true);
      setLoadError(null);
    } catch (error) {
      if (!mounted.current) return;
      setLoadError(errorText(error));
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  const probe = useCallback(async (site: ClashTestSite) => {
    setResults((prev) => ({ ...prev, [site.id]: { kind: "testing" } }));
    try {
      const result = await clashTestUrl(site.url);
      if (!mounted.current) return;
      setResults((prev) => ({ ...prev, [site.id]: { kind: "ok", result } }));
    } catch (error) {
      if (!mounted.current) return;
      setResults((prev) => ({
        ...prev,
        [site.id]: { kind: "failed", message: errorText(error) },
      }));
    }
  }, []);

  // Every site is independent, so they all go at once; the core is the only
  // thing they share and it handles several small requests without trouble.
  const probeAll = useCallback(async () => {
    if (sites.length === 0) return;
    setTestingAll(true);
    try {
      await Promise.all(sites.map((site) => probe(site)));
    } finally {
      if (mounted.current) setTestingAll(false);
    }
  }, [probe, sites]);

  const submit = useCallback(async () => {
    if (!draft || savingRef.current) return;
    const name = draft.name.trim();
    const url = draft.url.trim();
    if (!name || !url) {
      setDraftError(t("clash.prompts.required"));
      return;
    }
    const editingId = draft.id;
    const next: ClashTestSite[] = editingId
      ? sites.map((site) => (site.id === editingId ? { ...site, name, url } : site))
      : [...sites, { id: newId(), name, url }];

    savingRef.current = true;
    setSaving(true);
    setDraftError(null);
    try {
      await clashTestSave(next);
      setSites(next);
      // A changed URL makes the old answer meaningless.
      if (editingId) {
        setResults((prev) => {
          const copy = { ...prev };
          delete copy[editingId];
          return copy;
        });
      }
      setDraft(null);
    } catch (error) {
      // Keep the dialog and draft so the failure can be corrected.
      setDraftError(errorText(error));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [draft, sites, t]);

  const remove = useCallback(async () => {
    if (!pendingDelete || deleteBusy) return;
    const target = pendingDelete;
    const next = sites.filter((site) => site.id !== target.id);
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await clashTestSave(next);
      setSites(next);
      setResults((prev) => {
        const copy = { ...prev };
        delete copy[target.id];
        return copy;
      });
      setPendingDelete(null);
      toast.success(t("clash.messages.deleted"));
    } catch (error) {
      setDeleteError(errorText(error));
    } finally {
      setDeleteBusy(false);
    }
  }, [deleteBusy, pendingDelete, sites, t]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <div className="text-muted-foreground min-w-0 flex-[1_1_14rem] text-xs">
          {running === false
            ? t("clash.tests.offline")
            : running === null
              ? t("clash.core.checking")
              : t("clash.tests.hint")}
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={!canTest || testingAll || sites.length === 0}
          onClick={() => void probeAll()}
        >
          {testingAll ? (
            <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
          ) : (
            <RotateCw aria-hidden="true" className="size-3.5" />
          )}
          {testingAll ? t("clash.tests.testing") : t("clash.tests.testAll")}
        </Button>
        <Button
          size="sm"
          onClick={(event) => {
            draftTriggerRef.current = event.currentTarget;
            setDraftError(null);
            setDraft({ id: null, name: "", url: "" });
          }}
        >
          <Plus aria-hidden="true" className="size-3.5" />
          {t("clash.tests.add")}
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {loadError && !loaded ? (
          <Empty
            icon={Globe}
            text={loadError}
            action={
              <Button size="sm" variant="outline" onClick={() => void load()}>
                {t("clash.actions.retry")}
              </Button>
            }
          />
        ) : !loaded ? (
          <Loading text={t("clash.tests.loading")} />
        ) : sites.length === 0 ? (
          <Empty icon={Globe} text={t("clash.tests.empty")} />
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] gap-2 p-3">
            {sites.map((site) => (
              <SiteCard
                key={site.id}
                site={site}
                outcome={results[site.id]}
                running={running}
                onProbe={() => void probe(site)}
                onEdit={() => {
                  draftTriggerRef.current =
                    document.activeElement instanceof HTMLElement ? document.activeElement : null;
                  setDraftError(null);
                  setDraft({ id: site.id, name: site.name, url: site.url });
                }}
                onDelete={() => {
                  deleteTriggerRef.current =
                    document.activeElement instanceof HTMLElement ? document.activeElement : null;
                  setDeleteError(null);
                  setPendingDelete(site);
                }}
              />
            ))}
          </div>
        )}
      </div>

      <Dialog
        open={draft !== null}
        onOpenChange={(open) => {
          if (open || saving) return;
          setDraft(null);
          setDraftError(null);
        }}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = draftTriggerRef.current;
            draftTriggerRef.current = null;
            if (trigger?.isConnected) trigger.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle className="pe-8">
              {draft?.id ? t("clash.tests.edit") : t("clash.tests.add")}
            </DialogTitle>
            <DialogDescription id={hintId}>{t("clash.tests.addHint")}</DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <div className="grid gap-3">
              <div className="space-y-1.5">
                <Label htmlFor={nameId}>{t("clash.tests.nameLabel")}</Label>
                <Input
                  id={nameId}
                  autoFocus
                  placeholder={t("clash.tests.namePlaceholder")}
                  value={draft?.name ?? ""}
                  disabled={saving}
                  aria-invalid={draftError ? true : undefined}
                  aria-describedby={draftError ? `${hintId} ${draftErrorId}` : hintId}
                  onChange={(event) => {
                    setDraft((prev) => prev && { ...prev, name: event.target.value });
                    if (draftError) setDraftError(null);
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={urlId}>{t("clash.tests.urlLabel")}</Label>
                <Input
                  id={urlId}
                  inputMode="url"
                  placeholder="https://…"
                  value={draft?.url ?? ""}
                  disabled={saving}
                  aria-invalid={draftError ? true : undefined}
                  aria-describedby={draftError ? `${hintId} ${draftErrorId}` : hintId}
                  onChange={(event) => {
                    setDraft((prev) => prev && { ...prev, url: event.target.value });
                    if (draftError) setDraftError(null);
                  }}
                />
              </div>
              {draftError && (
                <p
                  id={draftErrorId}
                  role="alert"
                  className="text-foreground flex items-start gap-1.5 text-sm"
                >
                  <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0 break-words">{draftError}</span>
                </p>
              )}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => {
                  setDraft(null);
                  setDraftError(null);
                }}
              >
                {t("clash.prompts.cancel")}
              </Button>
              <Button type="submit" disabled={saving}>
                {saving && <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />}
                {draft?.id ? t("clash.actions.save") : t("clash.tests.add")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleteBusy) {
            setPendingDelete(null);
            setDeleteError(null);
          }
        }}
      >
        <AlertDialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = deleteTriggerRef.current;
            deleteTriggerRef.current = null;
            if (trigger?.isConnected) trigger.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("clash.actions.delete")}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              {t("clash.tests.confirmDelete", { name: pendingDelete?.name ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && (
            <p role="alert" className="text-foreground flex items-start gap-1.5 text-sm">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0 break-words">{deleteError}</span>
            </p>
          )}
          <AlertDialogFooter>
            <Button
              type="button"
              variant="outline"
              autoFocus
              disabled={deleteBusy}
              onClick={() => {
                setPendingDelete(null);
                setDeleteError(null);
              }}
            >
              {t("clash.prompts.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleteBusy}
              onClick={() => void remove()}
            >
              {deleteBusy && <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />}
              {t("clash.prompts.delete")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function SiteCard({
  site,
  outcome,
  running,
  onProbe,
  onEdit,
  onDelete,
}: {
  site: ClashTestSite;
  outcome: Outcome | undefined;
  running: boolean | null;
  onProbe: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t } = useAppTranslation();
  const testing = outcome?.kind === "testing";
  const canProbe = running === true && !testing;
  const statusId = useId();

  return (
    <div
      className={cn(
        "bg-card/40 flex flex-col rounded-lg border transition-colors",
        canProbe ? "hover:border-primary/40 hover:bg-accent/40" : "cursor-default"
      )}
    >
      <div className="flex items-start gap-1">
        <button
          type="button"
          disabled={!canProbe}
          aria-busy={testing}
          aria-label={t("clash.tests.probeNamed", { name: site.name })}
          aria-describedby={statusId}
          onClick={onProbe}
          className={cn(
            "focus-visible:outline-foreground text-foreground flex min-w-0 flex-1 flex-col gap-1.5 rounded-lg px-3 py-2.5 text-left outline-none focus-visible:outline-2 focus-visible:-outline-offset-2",
            canProbe ? "cursor-pointer" : "cursor-default"
          )}
        >
          <span className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="bg-muted text-foreground flex size-7 shrink-0 items-center justify-center rounded text-xs font-semibold uppercase"
            >
              {site.name.slice(0, 1)}
            </span>
            <span className="min-w-0 flex-1 truncate text-sm font-medium" title={site.name}>
              {site.name}
            </span>
          </span>

          <span
            className="text-muted-foreground block truncate font-mono text-[11px]"
            title={hostOf(site.url)}
          >
            {hostOf(site.url)}
          </span>

          <span id={statusId} className="flex min-h-5 items-center gap-1 text-xs">
            {testing ? (
              <>
                <Loader2
                  aria-hidden="true"
                  className="text-muted-foreground size-3.5 animate-spin"
                />
                <span className="text-muted-foreground">{t("clash.tests.testing")}</span>
              </>
            ) : outcome?.kind === "ok" ? (
              <>
                <CheckCircle2
                  aria-hidden="true"
                  className={cn("size-3.5 shrink-0", delayTone(outcome.result.delay))}
                />
                <span className={cn("font-mono tabular-nums", delayTone(outcome.result.delay))}>
                  {outcome.result.delay} ms
                </span>
                <span className="text-muted-foreground ml-auto shrink-0 font-mono text-[11px] tabular-nums">
                  HTTP {outcome.result.status}
                </span>
              </>
            ) : outcome?.kind === "failed" ? (
              <>
                <XCircle aria-hidden="true" className="text-foreground size-3.5 shrink-0" />
                <span className="text-foreground min-w-0 truncate">{t("clash.tests.failed")}</span>
              </>
            ) : (
              <span className="text-muted-foreground">{t("clash.tests.untested")}</span>
            )}
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-1 p-1.5">
          <IconButton title={t("clash.tests.editNamed", { name: site.name })} onClick={onEdit}>
            <Pencil aria-hidden="true" className="size-3.5" />
          </IconButton>
          <IconButton title={t("clash.tests.deleteNamed", { name: site.name })} onClick={onDelete}>
            <Trash2 aria-hidden="true" className="size-3.5" />
          </IconButton>
        </div>
      </div>
      {outcome?.kind === "failed" && (
        <div className="px-3.5 pb-3">
          <ErrorNote message={outcome.message} />
        </div>
      )}
    </div>
  );
}
