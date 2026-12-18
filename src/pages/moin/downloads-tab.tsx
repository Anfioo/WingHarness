// Adapted from moin (MIT), https://github.com/exxvius/moin at 79e7587.
// See `src-tauri/moin-core/UPSTREAM.md` for the porting record.

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Download, LoaderCircle, Plus, RefreshCw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import {
  isMoinError,
  moinCancelDownload,
  moinDeleteDownload,
  moinDeleteDownloads,
  moinErrorKey,
  moinMoveToCategory,
  moinPauseDownload,
  moinResumeDownload,
  moinRetryDownload,
  revealPath,
  type MoinCategory,
  type MoinTask,
  type MoinTaskProgress,
} from "@/commands";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useMoinCategories } from "@/hooks/use-moin-categories";
import { AddDownloadDialog } from "@/components/moin/add-download-dialog";
import { CategoryEditor } from "@/components/moin/category-editor";
import { CategoryManagerDialog } from "@/components/moin/category-manager-dialog";
import { categoryLabel } from "@/components/moin/category-card";
import {
  DownloadsActions,
  SortMenu,
  loadSortRules,
  saveSortRules,
  sortTasks,
  type SortRule,
} from "@/components/moin/downloads-toolbar";
import {
  TaskFilters,
  clearFilterState,
  isFilterActive,
  taskMatchesFilters,
  type StatusFilter,
  type TaskFilterState,
} from "@/components/moin/task-filters";
import { TaskBulkActions } from "@/components/moin/task-bulk-actions";
import { TaskList } from "@/components/moin/task-list";
import { canDelete, canPause, canResume } from "@/components/moin/task-row";
import type { TaskActionHandlers } from "@/components/moin/task-context-menu";

/**
 * Downloads tab: filter + sort + selection state, and every command the list can
 * fire. The task snapshot and the event subscription live in the page shell, so
 * this component never calls `useMoinTasks` itself — two snapshots would drift.
 */
interface PendingConfirmation {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  /** Resolves to an error message, or `null` when the action succeeded. */
  run: () => Promise<string | null>;
}

export default function DownloadsTab({
  tasks,
  progress,
  loading,
  error,
  reload,
}: {
  tasks: MoinTask[];
  progress: Record<string, MoinTaskProgress>;
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
}) {
  const { t } = useAppTranslation();
  const {
    categories,
    loading: categoriesLoading,
    error: categoriesError,
    create: createCategory,
    update: updateCategory,
    remove: removeCategory,
    reorder: reorderCategories,
  } = useMoinCategories();

  const [filters, setFilters] = useState<TaskFilterState>(clearFilterState);
  const [sort, setSort] = useState<SortRule[]>(loadSortRules);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [addOpen, setAddOpen] = useState(false);
  const [pending, setPending] = useState<PendingConfirmation | null>(null);
  const [pendingBusy, setPendingBusy] = useState(false);
  const [pendingError, setPendingError] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [focusTargetId, setFocusTargetId] = useState<string | null>(null);

  // Category management: the editor and the delete confirmation are shared by
  // the two entry points (the filter menu and the manager dialog), so they are
  // owned here rather than by either of them.
  const [managerOpen, setManagerOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<MoinCategory | null>(null);
  const [savingCategory, setSavingCategory] = useState(false);
  const [deletingCategory, setDeletingCategory] = useState<MoinCategory | null>(null);
  // The list as it was when a save started: the editor only closes once the
  // hook swaps in the saved list, so a rejected write keeps the draft open.
  const [pendingCategorySave, setPendingCategorySave] = useState<MoinCategory[] | null>(null);

  // Sort preference is the only thing this page persists; task data stays in the
  // backend. `saveSortRules` swallows storage failures.
  useEffect(() => {
    saveSortRules(sort);
  }, [sort]);

  // Drop selection and expansion for tasks that no longer exist.
  useEffect(() => {
    const ids = new Set(tasks.map((task) => task.id));
    const prune = (current: Set<string>) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of current) {
        if (ids.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : current;
    };
    setSelected(prune);
    setExpanded(prune);
  }, [tasks]);

  // `create` / `update` resolve even when the command is rejected — the hook
  // turns that into `categoriesError` — so the saved list itself is the success
  // signal.
  useEffect(() => {
    if (!pendingCategorySave || categories === pendingCategorySave) return;
    setEditorOpen(false);
    setEditing(null);
    setPendingCategorySave(null);
    toast.success(t("moin.category.saved"));
  }, [categories, pendingCategorySave, t]);

  const visible = useMemo(
    () =>
      sortTasks(
        tasks.filter((task) => taskMatchesFilters(task, filters)),
        sort,
        progress
      ),
    [tasks, filters, sort, progress]
  );

  const describeFailure = useCallback(
    (failure: unknown) => (isMoinError(failure) ? t(moinErrorKey(failure.code)) : String(failure)),
    [t]
  );

  const fail = useCallback(
    (failure: unknown) => {
      toast.error(describeFailure(failure));
    },
    [describeFailure]
  );

  const runCommand = useCallback(
    async (operation: () => Promise<void>) => {
      try {
        await operation();
        await reload();
      } catch (failure) {
        fail(failure);
      }
    },
    [fail, reload]
  );

  const selectedVisible = useMemo(
    () => visible.filter((task) => selected.has(task.id)),
    [visible, selected]
  );

  const allSelected = visible.length > 0 && selectedVisible.length === visible.length;
  const someSelected = selectedVisible.length > 0;
  const selectedDeletable = useMemo(() => selectedVisible.filter(canDelete), [selectedVisible]);
  const selectedPauseable = useMemo(() => selectedVisible.filter(canPause), [selectedVisible]);
  const selectedResumeable = useMemo(() => selectedVisible.filter(canResume), [selectedVisible]);

  const toggleSelect = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelected(allSelected ? new Set() : new Set(visible.map((task) => task.id)));
  };

  const toggleExpand = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openPending = (next: PendingConfirmation) => {
    setPendingBusy(false);
    setPendingError(null);
    setPending(next);
  };

  const copyUrl = async (task: MoinTask) => {
    try {
      await navigator.clipboard.writeText(task.url);
      toast.success(t("moin.action.copied"));
    } catch (failure) {
      fail(failure);
    }
  };

  const handlers: TaskActionHandlers = {
    onPause: (task) => void runCommand(() => moinPauseDownload(task.id)),
    onResume: (task) => void runCommand(() => moinResumeDownload(task.id)),
    onRetry: (task) => void runCommand(() => moinRetryDownload(task.id)),
    onCancel: (task) => void runCommand(() => moinCancelDownload(task.id)),
    onReveal: (task) => void runCommand(() => revealPath(task.dest)),
    onCopyUrl: (task) => void copyUrl(task),
    onMoveToCategory: (task, category) =>
      void runCommand(() => moinMoveToCategory([task.id], category)),
    onDelete: (task) => {
      const index = visible.findIndex((entry) => entry.id === task.id);
      const neighbor = visible[index + 1]?.id ?? visible[index - 1]?.id ?? "";
      openPending({
        title: t("moin.action.deleteTitle", { count: 1 }),
        description: (
          <>
            <span className="text-foreground block font-medium break-all">{task.filename}</span>
            <span className="block">{t("moin.action.deleteFilesKept")}</span>
          </>
        ),
        confirmLabel: t("moin.action.delete"),
        destructive: true,
        run: async () => {
          try {
            await moinDeleteDownload(task.id, false);
            await reload();
            setFocusTargetId(neighbor);
            return null;
          } catch (failure) {
            return describeFailure(failure);
          }
        },
      });
    },
  };

  const runBulk = async (targets: MoinTask[], operation: (id: string) => Promise<void>) => {
    setBulkBusy(true);
    try {
      let done = 0;
      let failed = 0;
      for (const task of targets) {
        try {
          await operation(task.id);
          done += 1;
        } catch {
          failed += 1;
        }
      }
      await reload();
      if (failed > 0) {
        toast.error(t("moin.action.partial", { done, failed }));
      }
    } finally {
      setBulkBusy(false);
    }
  };

  const bulkPause = () => {
    if (bulkBusy || selectedPauseable.length === 0) return;
    void runBulk(selectedPauseable, moinPauseDownload);
  };

  const bulkResume = () => {
    if (bulkBusy || selectedResumeable.length === 0) return;
    void runBulk(selectedResumeable, moinResumeDownload);
  };

  const bulkDelete = () => {
    if (bulkBusy) return;
    const targets = selectedDeletable;
    if (targets.length === 0) return;
    const ids = targets.map((task) => task.id);
    const skipped = selectedVisible.length - ids.length;
    openPending({
      title: t("moin.action.deleteTitle", { count: ids.length }),
      description: (
        <>
          {skipped > 0 && (
            <span className="block">{t("moin.action.deleteSkipActive", { count: skipped })}</span>
          )}
          <span className="block">{t("moin.action.deleteFilesKept")}</span>
        </>
      ),
      confirmLabel: t("moin.action.deleteRecords"),
      destructive: true,
      run: async () => {
        try {
          await moinDeleteDownloads(ids, false);
          await reload();
          setSelected((current) => {
            const next = new Set(current);
            for (const id of ids) next.delete(id);
            return next;
          });
          return null;
        } catch (failure) {
          return describeFailure(failure);
        }
      },
    });
  };

  const confirmPending = async () => {
    if (!pending || pendingBusy) return;
    setPendingBusy(true);
    setPendingError(null);
    const failure = await pending.run();
    if (failure) {
      setPendingError(failure);
      setPendingBusy(false);
      return;
    }
    setPendingBusy(false);
    setPending(null);
  };

  const clearFilters = () => setFilters(clearFilterState());

  const openCategoryCreate = () => {
    setEditing(null);
    setEditorOpen(true);
  };

  const openCategoryEdit = (category: MoinCategory) => {
    setEditing(category);
    setEditorOpen(true);
  };

  const closeCategoryEditor = () => {
    setEditorOpen(false);
    setEditing(null);
    setPendingCategorySave(null);
  };

  const submitCategory = async (category: MoinCategory) => {
    setSavingCategory(true);
    setPendingCategorySave(categories);
    try {
      if (editing) await updateCategory(category);
      else await createCategory(category);
    } finally {
      setSavingCategory(false);
    }
  };

  // Templates skip the editor, so they commit straight away.
  const createCategoryTemplate = (category: MoinCategory) => {
    setSavingCategory(true);
    void createCategory(category).finally(() => setSavingCategory(false));
  };

  const confirmCategoryDelete = async () => {
    const target = deletingCategory;
    if (!target) return;
    setSavingCategory(true);
    try {
      await removeCategory(target.id);
    } finally {
      setSavingCategory(false);
      setDeletingCategory(null);
    }
  };

  const initialLoading = loading && tasks.length === 0;
  const initialError = error !== null && tasks.length === 0;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <TaskFilters
        tasks={tasks}
        categories={categories}
        status={filters.status}
        onStatusChange={(next: StatusFilter) => setFilters({ ...filters, status: next })}
        categoryIds={filters.categoryIds}
        onCategoryIdsChange={(next) => setFilters({ ...filters, categoryIds: next })}
        onCreateCategory={openCategoryCreate}
        onManageCategories={() => setManagerOpen(true)}
        search={filters.search}
        onSearchChange={(next) => setFilters({ ...filters, search: next })}
        actions={
          <DownloadsActions
            loading={loading}
            onRefresh={() => void reload()}
            onAdd={() => setAddOpen(true)}
          />
        }
        beforeSearch={<SortMenu sort={sort} onSortChange={setSort} />}
        trailing={
          <TaskBulkActions
            selectedCount={selectedVisible.length}
            visibleCount={visible.length}
            pauseableCount={selectedPauseable.length}
            resumeableCount={selectedResumeable.length}
            deletableCount={selectedDeletable.length}
            busy={bulkBusy}
            onPause={bulkPause}
            onResume={bulkResume}
            onDelete={bulkDelete}
          />
        }
      />

      {error && tasks.length > 0 && (
        <div
          role="alert"
          className="border-border bg-muted/50 text-foreground flex flex-wrap items-start gap-2 rounded-lg border px-3 py-2 text-sm"
        >
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{t(error)}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => void reload()}
          >
            <RefreshCw aria-hidden className={loading ? "animate-spin" : ""} />
            {loading ? t("moin.common.refreshing") : t("moin.common.retry")}
          </Button>
        </div>
      )}

      {initialLoading ? (
        <div
          role="status"
          className="text-muted-foreground flex items-center justify-center gap-2 rounded-lg border py-12 text-sm"
        >
          <LoaderCircle aria-hidden className="size-4 animate-spin" />
          {t("moin.common.loading")}
        </div>
      ) : initialError ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-lg border px-4 py-12 text-center">
          <TriangleAlert aria-hidden className="size-6" />
          <p className="font-medium">{t("moin.common.loadFailedTitle")}</p>
          <p role="alert" className="text-muted-foreground max-w-md text-sm break-words">
            {error ? t(error) : null}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            autoFocus
            disabled={loading}
            onClick={() => void reload()}
          >
            <RefreshCw aria-hidden className={loading ? "animate-spin" : ""} />
            {t("moin.common.retry")}
          </Button>
        </div>
      ) : tasks.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-4 py-12 text-center">
          <Download aria-hidden className="text-muted-foreground size-8" />
          <p className="font-medium">{t("moin.common.empty")}</p>
          <p className="text-muted-foreground text-sm">{t("moin.common.emptyHint")}</p>
          <Button type="button" size="sm" autoFocus onClick={() => setAddOpen(true)}>
            <Plus />
            {t("moin.add.submit")}
          </Button>
        </div>
      ) : visible.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-4 py-12 text-center">
          <Download aria-hidden className="text-muted-foreground size-8" />
          <p className="font-medium">{t("moin.filter.noMatches")}</p>
          <p className="text-muted-foreground text-sm">{t("moin.filter.noMatchesHint")}</p>
          {isFilterActive(filters) && (
            <Button type="button" size="sm" variant="outline" onClick={clearFilters}>
              {t("moin.common.clearFilters")}
            </Button>
          )}
        </div>
      ) : (
        <TaskList
          tasks={visible}
          progress={progress}
          categories={categories}
          selected={selected}
          expanded={expanded}
          allSelected={allSelected}
          someSelected={someSelected}
          onToggleSelect={toggleSelect}
          onToggleSelectAll={toggleSelectAll}
          onToggleExpand={toggleExpand}
          handlers={handlers}
          focusTargetId={focusTargetId}
          onFocusHandled={() => setFocusTargetId(null)}
        />
      )}

      <AddDownloadDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        categories={categories}
        onAdded={reload}
      />

      <CategoryManagerDialog
        open={managerOpen}
        onOpenChange={setManagerOpen}
        categories={categories}
        tasks={tasks}
        loading={categoriesLoading}
        error={categoriesError}
        saving={savingCategory}
        onCreate={openCategoryCreate}
        onCreateTemplate={createCategoryTemplate}
        onEdit={openCategoryEdit}
        onDelete={setDeletingCategory}
        onReorder={reorderCategories}
      />

      <CategoryEditor
        open={editorOpen}
        category={editing}
        categories={categories}
        saving={savingCategory}
        onOpenChange={(open) => (open ? setEditorOpen(true) : closeCategoryEditor())}
        onSubmit={(category) => void submitCategory(category)}
      />

      <AlertDialog
        open={deletingCategory !== null}
        onOpenChange={(open) => !open && setDeletingCategory(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("moin.common.delete")}</AlertDialogTitle>
            <AlertDialogDescription>
              {deletingCategory
                ? t("moin.category.deleteConfirm", { name: categoryLabel(deletingCategory, t) })
                : ""}{" "}
              {t("moin.category.deleteUncategorized")} {t("moin.common.confirmDelete")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus disabled={savingCategory}>
              {t("moin.common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={savingCategory}
              className={buttonVariants({ variant: "destructive" })}
              onClick={() => void confirmCategoryDelete()}
            >
              {t("moin.common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open && !pendingBusy) {
            setPending(null);
            setPendingError(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pending?.title ?? ""}</AlertDialogTitle>
            <AlertDialogDescription>{pending?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          {pendingError && (
            <p role="alert" className="text-foreground flex items-start gap-1.5 text-sm">
              <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0 break-words">{pendingError}</span>
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus disabled={pendingBusy}>
              {t("moin.common.cancel")}
            </AlertDialogCancel>
            <Button
              type="button"
              variant={pending?.destructive ? "destructive" : "default"}
              disabled={pendingBusy}
              aria-busy={pendingBusy}
              className="focus-visible:outline-foreground focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-offset-2"
              onClick={() => void confirmPending()}
            >
              {pendingBusy && <LoaderCircle aria-hidden className="animate-spin" />}
              {pending?.confirmLabel}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
