import { useCallback, useEffect, useRef, useState } from "react";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import {
  FileCode,
  FilePlus2,
  FileText,
  Loader2,
  Pencil,
  RefreshCw,
  Save,
  ScrollText,
  Terminal,
  Trash2,
  TriangleAlert,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import {
  clashApply,
  clashPreview,
  clashProfileCreate,
  clashProfileDelete,
  clashProfileImport,
  clashProfileRead,
  clashProfileSelect,
  clashProfileWrite,
  clashRuleCreate,
  clashRuleDelete,
  clashRuleImportText,
  clashRuleRead,
  clashRuleRename,
  clashRuleToggle,
  clashRuleWrite,
  type ClashCompileView,
  type ClashProfile,
  type ClashRuleFileInfo,
  type ClashSummary,
} from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeEditor } from "@/components/code-editor";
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
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { languageFor } from "./languages";
import {
  Empty,
  IconButton,
  PromptDialog,
  Segmented,
  errorText,
  formatBytes,
  type PromptState,
} from "./shared";

type Kind = "rules" | "profiles";
type View = "edit" | "output";
type Target = { kind: Kind; id: string };
type LoadedDoc = Target & { content: string; saved: string };
type SwitchIntent = { proceed: () => void | Promise<void> };
type CompileResult = { view: ClashCompileView; sourceId: string | null };

export function SettingsTab({
  summary,
  refresh,
}: {
  summary: ClashSummary | null;
  refresh: () => Promise<void>;
}) {
  const { t } = useAppTranslation();

  const [tab, setTab] = useState<Kind>("rules");
  const [view, setView] = useState<View>("edit");
  // The pending target and the loaded document are kept apart: nothing about
  // the loaded file changes until its replacement has actually been read.
  const [doc, setDoc] = useState<LoadedDoc | null>(null);
  const [pending, setPending] = useState<Target | null>(null);
  const [openError, setOpenError] = useState<(Target & { message: string }) | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<CompileResult | null>(null);
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Target | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [switchGuard, setSwitchGuard] = useState<SwitchIntent | null>(null);
  const [guardBusy, setGuardBusy] = useState<"save" | null>(null);
  const [guardError, setGuardError] = useState<string | null>(null);

  const requestSeq = useRef(0);
  const guardTriggerRef = useRef<HTMLElement | null>(null);
  const deleteTriggerRef = useRef<HTMLElement | null>(null);
  const docRef = useRef<LoadedDoc | null>(doc);
  useEffect(() => {
    docRef.current = doc;
  }, [doc]);

  const dirty = doc ? doc.content !== doc.saved : false;
  const activeProfile = summary?.activeProfile ?? null;

  const persist = useCallback(async (target: LoadedDoc) => {
    if (target.kind === "rules") {
      await clashRuleWrite(target.id, target.content);
    } else {
      await clashProfileWrite(target.id, target.content);
    }
  }, []);

  const openItem = useCallback(async (kind: Kind, id: string) => {
    const seq = ++requestSeq.current;
    setPending({ kind, id });
    setOpenError(null);
    try {
      const text = kind === "rules" ? await clashRuleRead(id) : await clashProfileRead(id);
      if (seq !== requestSeq.current) return;
      setDoc({ kind, id, content: text, saved: text });
      setTab(kind);
      setPending(null);
      setView("edit");
    } catch (error) {
      if (seq !== requestSeq.current) return;
      // Keep whatever was loaded before (the failure must not replace it), but
      // say which target failed so it can be retried.
      setPending(null);
      setOpenError({ kind, id, message: errorText(error) });
      const current = docRef.current;
      if (current && current.kind !== kind) setTab(current.kind);
    }
  }, []);

  // Land on something rather than an empty editor.
  const firstFor = useCallback(
    (kind: Kind): Target | null => {
      if (!summary) return null;
      if (kind === "rules") {
        return summary.rules[0] ? { kind: "rules", id: summary.rules[0].filename } : null;
      }
      // Apply compiles whatever is open, so open the profile already in force.
      // Opening the first file instead would make an untouched Apply switch away.
      const profile = summary.profiles.find((item) => item.active) ?? summary.profiles[0];
      return profile ? { kind: "profiles", id: profile.id } : null;
    },
    [summary]
  );

  useEffect(() => {
    if (pending || openError) return;
    if (doc && doc.kind === tab) return;
    const first = firstFor(tab);
    if (first) void openItem(first.kind, first.id);
  }, [doc, firstFor, openError, openItem, pending, tab]);

  const save = useCallback(async () => {
    if (!doc || !dirty || saving) return;
    setSaving(true);
    const snapshot = doc;
    try {
      await persist(snapshot);
      setDoc((current) =>
        current && current.kind === snapshot.kind && current.id === snapshot.id
          ? { ...current, saved: snapshot.content }
          : current
      );
      toast.success(t("clash.messages.saved"));
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setSaving(false);
    }
  }, [dirty, doc, persist, saving, t]);

  const compile = useCallback(
    async (mode: "preview" | "apply") => {
      if (dirty) {
        toast.info(t("clash.editor.saveFirst"));
        return;
      }
      // Apply is the switch: the profile open in the editor becomes the active
      // one and is compiled, so no separate radio click is needed. Preview only
      // compiles, so it must not move the active choice.
      const previous = activeProfile;
      const target = doc?.kind === "profiles" ? doc.id : null;
      const switching = mode === "apply" && target !== null && target !== previous;
      const sourceId = mode === "apply" ? (target ?? activeProfile) : (activeProfile ?? target);
      setBusy(mode);
      try {
        if (switching && target) {
          await clashProfileSelect(target);
        }
        const next = mode === "preview" ? await clashPreview() : await clashApply(true);
        setResult({ view: next, sourceId });
        setView("output");
        toast.success(
          mode === "preview" ? t("clash.messages.previewed") : t("clash.messages.applied")
        );
        await refresh();
      } catch (error) {
        // A failed compile did not change the config in force; put the previous
        // choice back so the list does not show a switch that never happened.
        if (switching && previous) {
          await clashProfileSelect(previous).catch(() => undefined);
        }
        toast.error(errorText(error));
      } finally {
        setBusy(null);
      }
    },
    [activeProfile, dirty, doc, refresh, t]
  );

  const guardDirty = useCallback(
    (intent: SwitchIntent) => {
      if (!doc || doc.content === doc.saved) {
        void intent.proceed();
        return;
      }
      setGuardError(null);
      setGuardBusy(null);
      guardTriggerRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setSwitchGuard(intent);
    },
    [doc]
  );

  const requestOpen = useCallback(
    (kind: Kind, id: string) => {
      if (pending) return;
      if (doc && doc.kind === kind && doc.id === id) {
        setOpenError(null);
        return;
      }
      guardDirty({ proceed: () => openItem(kind, id) });
    },
    [doc, guardDirty, openItem, pending]
  );

  const requestSwitchKind = useCallback(
    (next: Kind) => {
      if (next === tab) return;
      guardDirty({
        proceed: () => {
          setOpenError(null);
          setTab(next);
          const first = firstFor(next);
          if (first) {
            void openItem(first.kind, first.id);
          } else {
            requestSeq.current += 1;
            setPending(null);
            setDoc(null);
          }
        },
      });
    },
    [firstFor, guardDirty, openItem, tab]
  );

  const discardAndContinue = useCallback(async () => {
    const intent = switchGuard;
    if (!intent) return;
    // Drop the draft before leaving so the next target opens cleanly.
    setDoc((current) => (current ? { ...current, content: current.saved } : current));
    setSwitchGuard(null);
    await intent.proceed();
  }, [switchGuard]);

  const saveAndContinue = useCallback(async () => {
    const intent = switchGuard;
    if (!intent || !doc) return;
    const snapshot = doc;
    setGuardBusy("save");
    setGuardError(null);
    try {
      await persist(snapshot);
      setDoc((current) =>
        current && current.kind === snapshot.kind && current.id === snapshot.id
          ? { ...current, saved: snapshot.content }
          : current
      );
      setSwitchGuard(null);
      await intent.proceed();
    } catch (error) {
      // Save failed: stay on the current document with the draft intact.
      setGuardError(errorText(error));
    } finally {
      setGuardBusy(null);
    }
  }, [doc, persist, switchGuard]);

  const createItem = useCallback(() => {
    const kind = tab;
    guardDirty({
      proceed: () => {
        setPrompt({
          title: kind === "rules" ? t("clash.prompts.newRule") : t("clash.prompts.newProfile"),
          label: t("clash.prompts.nameLabel"),
          value: "",
          confirmLabel: t("clash.actions.create"),
          onSubmit: async (name) => {
            const created =
              kind === "rules" ? await clashRuleCreate(name) : await clashProfileCreate(name);
            await refresh();
            await openItem(kind, created);
          },
        });
      },
    });
  }, [guardDirty, openItem, refresh, t, tab]);

  const importProfile = useCallback(async () => {
    const picked = await pickFile({
      multiple: false,
      filters: [{ name: "YAML", extensions: ["yaml", "yml"] }],
    });
    if (typeof picked !== "string") return;
    guardDirty({
      proceed: async () => {
        try {
          const id = await clashProfileImport(picked);
          await refresh();
          await openItem("profiles", id);
        } catch (error) {
          toast.error(errorText(error));
        }
      },
    });
  }, [guardDirty, openItem, refresh]);

  const importRules = useCallback(() => {
    guardDirty({
      proceed: () => {
        setPrompt({
          title: t("clash.prompts.importRules"),
          label: t("clash.prompts.rulesLabel"),
          value: "",
          multiline: true,
          confirmLabel: t("clash.actions.import"),
          onSubmit: async (text) => {
            const filename = await clashRuleImportText("imported", text);
            await refresh();
            await openItem("rules", filename);
          },
        });
      },
    });
  }, [guardDirty, openItem, refresh, t]);

  const renameItem = useCallback(() => {
    const current = doc;
    if (!current || current.kind !== "rules" || pending) return;
    guardDirty({
      proceed: () => {
        setPrompt({
          title: t("clash.prompts.rename"),
          label: t("clash.prompts.nameLabel"),
          value: current.id.replace(/\.prism\.yaml$/, ""),
          confirmLabel: t("clash.actions.rename"),
          onSubmit: async (name) => {
            const filename = await clashRuleRename(current.id, name);
            await refresh();
            await openItem("rules", filename);
          },
        });
      },
    });
  }, [doc, guardDirty, openItem, pending, refresh, t]);

  const deleteItem = useCallback(async () => {
    if (!pendingDelete || deleteBusy) return;
    const target = pendingDelete;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      if (target.kind === "rules") {
        await clashRuleDelete(target.id);
      } else {
        await clashProfileDelete(target.id);
      }
      setPendingDelete(null);
      const current = docRef.current;
      if (current && current.kind === target.kind && current.id === target.id) {
        requestSeq.current += 1;
        setDoc(null);
        setPending(null);
      }
      if (pending && pending.kind === target.kind && pending.id === target.id) {
        setPending(null);
      }
      setOpenError(null);
      toast.success(t("clash.messages.deleted"));
      await refresh();
    } catch (error) {
      setDeleteError(errorText(error));
    } finally {
      setDeleteBusy(false);
    }
  }, [deleteBusy, pending, pendingDelete, refresh, t]);

  const toggleRule = useCallback(
    async (file: ClashRuleFileInfo, enabled: boolean) => {
      try {
        await clashRuleToggle(file.filename, enabled);
        await refresh();
      } catch (error) {
        toast.error(errorText(error));
      }
    },
    [refresh]
  );

  const titleTarget = pending ?? doc;
  const titleId = titleTarget?.id ?? "—";

  return (
    <div className="@container flex min-h-0 flex-1 flex-col @min-[46rem]:flex-row">
      <aside className="flex max-h-56 min-h-0 w-full shrink-0 flex-col border-b @min-[46rem]:max-h-none @min-[46rem]:w-56 @min-[46rem]:border-r @min-[46rem]:border-b-0">
        <div className="flex flex-wrap items-center gap-1 border-b px-2.5 py-2">
          <Segmented
            label={t("clash.tabs.kindLabel")}
            value={tab}
            onChange={requestSwitchKind}
            options={[
              { value: "rules", label: t("clash.tabs.rules") },
              { value: "profiles", label: t("clash.tabs.profiles") },
            ]}
          />
          <div className="ml-auto flex items-center">
            <IconButton title={t("clash.actions.new")} onClick={createItem}>
              <FilePlus2 aria-hidden="true" className="size-3.5" />
            </IconButton>
            <IconButton
              title={
                tab === "rules" ? t("clash.actions.importRules") : t("clash.actions.importFile")
              }
              onClick={() => (tab === "rules" ? importRules() : void importProfile())}
            >
              <Upload aria-hidden="true" className="size-3.5" />
            </IconButton>
            <IconButton title={t("clash.actions.refresh")} onClick={() => void refresh()}>
              <RefreshCw aria-hidden="true" className="size-3.5" />
            </IconButton>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto py-1">
          {tab === "rules" ? (
            summary?.rules.length ? (
              summary.rules.map((file) => (
                <RuleRow
                  key={file.filename}
                  file={file}
                  active={doc?.kind === "rules" && doc.id === file.filename}
                  onOpen={() => requestOpen("rules", file.filename)}
                  onToggle={(enabled) => void toggleRule(file, enabled)}
                />
              ))
            ) : (
              <Empty icon={ScrollText} text={t("clash.empty.rules")} />
            )
          ) : summary?.profiles.length ? (
            summary.profiles.map((profile) => (
              <ProfileRow
                key={profile.id}
                profile={profile}
                active={doc?.kind === "profiles" && doc.id === profile.id}
                onOpen={() => requestOpen("profiles", profile.id)}
              />
            ))
          ) : (
            <Empty icon={FileText} text={t("clash.empty.profiles")} />
          )}
        </div>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-1 border-b px-3 py-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-muted-foreground min-w-0 truncate text-sm" title={titleId}>
              {titleId}
            </span>
            {pending && (
              <span
                role="status"
                className="text-muted-foreground flex shrink-0 items-center gap-1 text-xs"
              >
                <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                {t("clash.editor.opening")}
              </span>
            )}
            {dirty && <Badge className="shrink-0">{t("clash.editor.unsaved")}</Badge>}
          </div>
          <Segmented
            label={t("clash.tabs.viewLabel")}
            value={view}
            onChange={setView}
            options={[
              { value: "edit", label: t("clash.tabs.edit") },
              { value: "output", label: t("clash.output.title") },
            ]}
          />
          <IconButton
            title={t("clash.actions.save")}
            onClick={() => void save()}
            disabled={!dirty || pending !== null || saving}
          >
            {saving ? (
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
            ) : (
              <Save aria-hidden="true" className="size-3.5" />
            )}
          </IconButton>
          {doc?.kind === "rules" && (
            <IconButton
              title={t("clash.actions.rename")}
              onClick={renameItem}
              disabled={pending !== null}
            >
              <Pencil aria-hidden="true" className="size-3.5" />
            </IconButton>
          )}
          <IconButton
            title={t("clash.actions.delete")}
            onClick={() => {
              if (!doc) return;
              deleteTriggerRef.current =
                document.activeElement instanceof HTMLElement ? document.activeElement : null;
              setDeleteError(null);
              setPendingDelete({ kind: doc.kind, id: doc.id });
            }}
            disabled={!doc || pending !== null}
          >
            <Trash2 aria-hidden="true" className="size-3.5" />
          </IconButton>
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null || pending !== null}
            onClick={() => void compile("preview")}
          >
            {busy === "preview" ? (
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw aria-hidden="true" className="size-3.5" />
            )}
            {t("clash.actions.preview")}
          </Button>
          <Button
            size="sm"
            disabled={busy !== null || pending !== null}
            onClick={() => void compile("apply")}
          >
            {busy === "apply" && <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />}
            {t("clash.actions.apply")}
          </Button>
        </div>

        {openError && (
          <div className="text-foreground bg-muted/30 flex flex-wrap items-center gap-2 border-b px-3 py-2 text-xs">
            <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 break-words">
              {t("clash.editor.openFailed", {
                name: openError.id,
                detail: openError.message,
              })}
            </span>
            <Button
              size="xs"
              variant="outline"
              onClick={() => requestOpen(openError.kind, openError.id)}
            >
              {t("clash.actions.retry")}
            </Button>
          </div>
        )}

        {view === "edit" ? (
          doc ? (
            <CodeEditor
              key={`${doc.kind}:${doc.id}`}
              value={doc.content}
              readOnly={pending !== null}
              language={languageFor(doc.id)}
              onChange={(next) => {
                if (pending) return;
                setDoc((current) =>
                  current && current.kind === doc.kind && current.id === doc.id
                    ? { ...current, content: next }
                    : current
                );
              }}
            />
          ) : (
            <Empty icon={FileCode} text={t("clash.editor.empty")} />
          )
        ) : (
          <OutputPane result={result} currentKind={doc?.kind ?? null} currentId={doc?.id ?? null} />
        )}
      </section>

      <PromptDialog
        state={prompt}
        onChange={(value) => setPrompt(prompt && { ...prompt, value })}
        onClose={() => setPrompt(null)}
        labels={{
          confirm: t("clash.prompts.confirm"),
          cancel: t("clash.prompts.cancel"),
          required: t("clash.prompts.required"),
        }}
      />

      <Dialog
        open={switchGuard !== null}
        onOpenChange={(open) => {
          if (!open && guardBusy === null) setSwitchGuard(null);
        }}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = guardTriggerRef.current;
            guardTriggerRef.current = null;
            if (trigger?.isConnected) trigger.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle className="pe-8">{t("clash.editor.unsavedSwitchTitle")}</DialogTitle>
            <DialogDescription>
              {t("clash.editor.unsavedSwitchBody", { name: doc?.id ?? "" })}
            </DialogDescription>
          </DialogHeader>
          {guardError && (
            <p role="alert" className="text-foreground flex items-start gap-1.5 text-sm">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0 break-words">{guardError}</span>
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              autoFocus
              disabled={guardBusy !== null}
              onClick={() => setSwitchGuard(null)}
            >
              {t("clash.prompts.cancel")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={guardBusy !== null}
              onClick={() => void discardAndContinue()}
            >
              {t("clash.editor.discardAndContinue")}
            </Button>
            <Button
              type="button"
              disabled={guardBusy !== null}
              onClick={() => void saveAndContinue()}
            >
              {guardBusy === "save" && (
                <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
              )}
              {t("clash.editor.saveAndContinue")}
            </Button>
          </DialogFooter>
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
              {t("clash.messages.confirmDelete", { name: pendingDelete?.id ?? "" })}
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
              onClick={() => void deleteItem()}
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

function RuleRow({
  file,
  active,
  onOpen,
  onToggle,
}: {
  file: ClashRuleFileInfo;
  active: boolean;
  onOpen: () => void;
  onToggle: (enabled: boolean) => void;
}) {
  const { t } = useAppTranslation();
  const name = file.filename.replace(/\.prism\.yaml$/, "");
  return (
    <div
      className={cn(
        "relative flex items-center gap-1 pr-2 pl-1.5",
        active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60"
      )}
    >
      {active && (
        <span
          aria-hidden="true"
          className="bg-primary absolute top-1 bottom-1 left-0 w-0.5 rounded-full"
        />
      )}
      <label className="flex size-7 shrink-0 cursor-pointer items-center justify-center">
        <input
          type="checkbox"
          className="accent-primary focus-visible:outline-foreground size-3.5 shrink-0 rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
          checked={file.enabled}
          aria-label={t("clash.tabs.enableRule", { name })}
          onChange={(event) => onToggle(event.target.checked)}
        />
      </label>
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? "true" : undefined}
        className="focus-visible:outline-foreground flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-1.5 text-left text-sm outline-none focus-visible:outline-2 focus-visible:-outline-offset-2"
      >
        <span
          className={cn("min-w-0 flex-1 truncate", !file.enabled && "text-muted-foreground")}
          title={name}
        >
          {name}
        </span>
        <span className="text-muted-foreground shrink-0 text-right font-mono text-[11px] tabular-nums">
          {file.ruleCount}
        </span>
      </button>
    </div>
  );
}

function ProfileRow({
  profile,
  active,
  onOpen,
}: {
  profile: ClashProfile;
  active: boolean;
  onOpen: () => void;
}) {
  const { t } = useAppTranslation();
  return (
    <div
      className={cn(
        "relative flex items-center pr-2 pl-1",
        active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60"
      )}
    >
      {active && (
        <span
          aria-hidden="true"
          className="bg-primary absolute top-1 bottom-1 left-0 w-0.5 rounded-full"
        />
      )}
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? "true" : undefined}
        className="focus-visible:outline-foreground flex min-w-0 flex-1 items-center gap-2 rounded px-1.5 py-1.5 text-left text-sm outline-none focus-visible:outline-2 focus-visible:-outline-offset-2"
      >
        {/* Read-only: the dot and text say which profile is in force. The switch
            itself is the Apply button, so this row only opens the file. */}
        <span
          aria-hidden="true"
          className={cn(
            "size-3 shrink-0 rounded-full border",
            profile.active ? "border-primary bg-primary" : "border-muted-foreground/50"
          )}
        />
        <span className="min-w-0 flex-1 truncate" title={profile.name}>
          {profile.name}
        </span>
        {profile.active && (
          <span className="text-primary shrink-0 text-[11px] font-medium">
            {t("clash.tabs.inForce")}
          </span>
        )}
        <span className="text-muted-foreground shrink-0 text-right font-mono text-[11px] tabular-nums">
          {formatBytes(profile.size)}
        </span>
      </button>
    </div>
  );
}

function OutputPane({
  result,
  currentKind,
  currentId,
}: {
  result: CompileResult | null;
  currentKind: Kind | null;
  currentId: string | null;
}) {
  const { t } = useAppTranslation();
  if (!result) {
    return <Empty icon={Terminal} text={t("clash.output.empty")} />;
  }
  const { stats, trace } = result.view;
  // Only patches that actually added or removed an element are worth reading;
  // count-only patches (a changed port, say) would just repeat the header.
  const changed = trace.filter(
    (entry) => entry.diffAdded.length > 0 || entry.diffRemoved.length > 0
  );
  const staleSource =
    currentKind === "profiles" &&
    result.sourceId !== null &&
    currentId !== null &&
    currentId !== result.sourceId;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2 text-xs">
        {result.sourceId && (
          <span className="inline-flex items-center gap-1.5">
            <span>{t("clash.output.compiledFrom", { name: result.sourceId })}</span>
            {staleSource && <Badge variant="outline">{t("clash.output.stale")}</Badge>}
          </span>
        )}
        <span>
          {t("clash.output.stats", {
            total: stats.totalPatches,
            ok: stats.succeeded,
            skipped: stats.skipped,
          })}
        </span>
        <span>
          {t("clash.output.changes", {
            added: stats.totalAdded,
            removed: stats.totalRemoved,
            modified: stats.totalModified,
          })}
        </span>
        <span className="tabular-nums">{(stats.totalDurationUs / 1000).toFixed(1)} ms</span>
        <span className="ml-auto hidden sm:inline">{t("clash.output.onlyChanges")}</span>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {changed.length === 0 ? (
          <Empty icon={Terminal} text={t("clash.output.noChanges")} />
        ) : (
          <div className="divide-y">
            {changed.map((entry) => (
              <section key={entry.patchId} className="px-3 py-2.5">
                <header className="flex items-center gap-2 text-xs">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      entry.conditionMatched ? "bg-emerald-500" : "bg-muted-foreground"
                    )}
                  />
                  <span
                    className="min-w-0 flex-1 truncate font-medium"
                    title={entry.sourceFile ?? entry.patchId}
                  >
                    {entry.sourceFile ?? entry.patchId}
                  </span>
                  <span className="text-muted-foreground shrink-0">{entry.opName}</span>
                  <span className="text-muted-foreground shrink-0 font-mono tabular-nums">
                    +{entry.added} −{entry.removed} ~{entry.modified}
                  </span>
                </header>
                <div className="mt-1.5 flex flex-col gap-0.5 font-mono text-xs leading-5">
                  {entry.diffRemoved.map((line, index) => (
                    <ChangeLine key={`removed-${index}`} sign="-" line={line} />
                  ))}
                  {entry.diffAdded.map((line, index) => (
                    <ChangeLine key={`added-${index}`} sign="+" line={line} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** One element the compile added or removed, in the engine's own words. */
function ChangeLine({ sign, line }: { sign: "-" | "+"; line: string }) {
  return (
    <div
      className={cn(
        "flex gap-1.5 rounded px-1.5 py-0.5",
        sign === "+"
          ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
          : "bg-rose-500/10 text-rose-700 dark:text-rose-400"
      )}
    >
      <span className="shrink-0 opacity-70 select-none">{sign}</span>
      <span className="min-w-0 break-all whitespace-pre-wrap">{line}</span>
    </div>
  );
}
