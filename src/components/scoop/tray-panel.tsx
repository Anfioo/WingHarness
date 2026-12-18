import { Fragment, useState } from "react";
import { DndContext, closestCenter, type DragEndEvent } from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  AlertTriangle,
  Eye,
  EyeOff,
  GripVertical,
  Pin,
  RefreshCw,
  RotateCcw,
  Search,
} from "lucide-react";
import { toast } from "sonner";
import { openPath, type TrayApp } from "@/commands";
import { TrayAppIcon } from "@/components/tray-apps/app-icon";
import { TrayMenuPreview } from "@/components/tray-apps/menu-preview";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useTrayAppsPage } from "@/hooks/use-tray-apps-page";
import { cn } from "@/lib/utils";

/**
 * The tray's second-level menu settings, as a tab of the Scoop page: which
 * Scoop apps it offers, which of them sit at the top, and the order they are
 * drawn in.
 *
 * The tray reads these lists whenever its popup opens, so every change is saved
 * as it is made and the preview on the right is the same component tree the
 * popup draws. Dragging a row is the order; dropping across the divider pins or
 * unpins that app. The list is a dnd-kit sortable, so the rows part to show
 * where the dragged one will land.
 */
export function ScoopTrayPanel() {
  const { t } = useAppTranslation();
  const page = useTrayAppsPage();
  const [launching, setLaunching] = useState<string | null>(null);
  const firstLoad = page.loading && page.view === null;

  const launch = async (app: TrayApp) => {
    setLaunching(app.id);
    try {
      await openPath(app.path);
    } catch (cause) {
      toast.error(t("trayApps.launchFailed"), { description: String(cause) });
    } finally {
      setLaunching(null);
    }
  };

  const pinnedIds = new Set((page.view?.pinned ?? []).map((id) => id.toLowerCase()));
  const firstUnpinned = page.filtered.findIndex((app) => !pinnedIds.has(app.id.toLowerCase()));
  const pinnedCount = firstUnpinned === -1 ? page.filtered.length : firstUnpinned;

  // A filtered list is a different sequence from the saved one, so dragging is
  // off until the search is cleared: dropping then has one unambiguous meaning.
  const sortDisabled = page.query.trim().length > 0;

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const ids = page.filtered.map((app) => app.id);
    const oldIndex = ids.indexOf(String(active.id));
    const overIndex = ids.indexOf(String(over.id));
    if (oldIndex < 0 || overIndex < 0) return;

    const next = arrayMove(ids, oldIndex, overIndex);
    const draggedIndex = next.indexOf(String(active.id));
    const remaining = next.filter((id) => id !== active.id);
    // Insert before the row that follows the drop position, or at the end.
    page.move(String(active.id), remaining[draggedIndex] ?? null);
  };

  const nothingSaved =
    !page.view ||
    (page.view.pinned.length === 0 &&
      page.view.hidden.length === 0 &&
      page.view.order.length === 0);

  return (
    <div className="short:gap-2 flex min-h-0 w-full flex-1 flex-col gap-3 overflow-y-auto">
      <div className="flex shrink-0 flex-col gap-0.5">
        <p className="text-muted-foreground text-sm">{t("trayApps.subtitle")}</p>
        <p className="text-muted-foreground text-xs">
          {sortDisabled ? t("trayApps.action.dragDisabled") : t("trayApps.dragHint")}
        </p>
      </div>

      {page.loadError && page.view !== null && (
        <div
          role="alert"
          className="border-destructive/40 bg-destructive/5 text-foreground flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm"
        >
          <AlertTriangle className="size-4 shrink-0 text-red-600 dark:text-red-400" />
          <span className="min-w-0 flex-1 break-words">
            {t("trayApps.loadFailed")} {page.loadError}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page.loading}
            onClick={() => void page.refresh()}
          >
            {t("trayApps.refresh")}
          </Button>
        </div>
      )}

      {page.saveError && (
        <div
          role="alert"
          className="text-foreground flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm"
        >
          <AlertTriangle className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="min-w-0 flex-1 break-words">{t("trayApps.saveFailed")}</span>
        </div>
      )}

      <div className="grid min-h-[34rem] flex-1 grid-cols-1 grid-rows-[1fr_15rem] items-stretch gap-4 @4xl:min-h-72 @4xl:grid-cols-[minmax(0,1fr)_minmax(17rem,22.5rem)] @4xl:grid-rows-1">
        <section className="border-border flex min-h-0 flex-col overflow-hidden rounded-xl border">
          <div className="border-border flex flex-wrap items-center gap-2 border-b p-3">
            <div className="relative min-w-40 flex-1">
              <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
              <Input
                value={page.query}
                onChange={(event) => page.setQuery(event.target.value)}
                placeholder={t("trayApps.search")}
                aria-label={t("trayApps.search")}
                className="pl-8"
              />
            </div>
            {page.view === null ? (
              firstLoad ? (
                <Skeleton className="h-3 w-40" />
              ) : (
                <span className="text-muted-foreground text-xs" aria-hidden>
                  —
                </span>
              )
            ) : (
              <span className="text-muted-foreground text-xs tabular-nums">
                {t("trayApps.summary", {
                  showing: page.counts.showing,
                  total: page.counts.total,
                  pinned: page.counts.pinned,
                  hidden: page.counts.hidden,
                })}
              </span>
            )}
            <Button
              variant="ghost"
              size="sm"
              disabled={nothingSaved || firstLoad}
              onClick={page.reset}
              title={t("trayApps.reset")}
            >
              <RotateCcw className="size-4" />
              {t("trayApps.reset")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={page.loading}
              onClick={() => void page.refresh()}
              title={t("trayApps.refresh")}
            >
              <RefreshCw className={cn("size-4", page.loading && "animate-spin")} />
              {t("trayApps.refresh")}
            </Button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {firstLoad ? (
              <div aria-busy="true" className="space-y-1 p-2">
                {[0, 1, 2, 3, 4].map((row) => (
                  <Skeleton key={row} className="h-11 w-full rounded-md" />
                ))}
              </div>
            ) : page.loadError && page.view === null ? (
              <div
                role="alert"
                className="text-foreground flex flex-col items-start gap-2 px-4 py-8 text-xs"
              >
                <span className="flex items-start gap-1.5 break-words">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
                  {t("trayApps.loadFailed")} {page.loadError}
                </span>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={page.loading}
                  onClick={() => void page.refresh()}
                >
                  {t("trayApps.refresh")}
                </Button>
              </div>
            ) : page.filtered.length === 0 ? (
              <EmptyState query={page.query} folder={page.view?.folder ?? ""} />
            ) : (
              <DndContext collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                <SortableContext
                  items={page.filtered.map((app) => app.id)}
                  strategy={verticalListSortingStrategy}
                  disabled={sortDisabled}
                >
                  <div className="p-1">
                    {page.filtered.map((app, index) => (
                      <Fragment key={app.id}>
                        {index === pinnedCount &&
                          pinnedCount > 0 &&
                          pinnedCount < page.filtered.length && (
                            <div className="bg-border mx-2 my-1 h-px" />
                          )}
                        <SettingsRow
                          app={app}
                          pinned={pinnedIds.has(app.id.toLowerCase())}
                          hidden={(page.view?.hidden ?? []).includes(app.id)}
                          launching={launching === app.id}
                          sortDisabled={sortDisabled}
                          onTogglePin={() => page.togglePin(app)}
                          onToggleHide={() => page.toggleHide(app)}
                          onLaunch={() => void launch(app)}
                        />
                      </Fragment>
                    ))}
                  </div>
                </SortableContext>
              </DndContext>
            )}
          </div>

          <footer className="border-border text-muted-foreground shrink-0 border-t px-3 py-2 text-[11px]">
            {firstLoad ? (
              <Skeleton className="h-3 w-48" />
            ) : page.view === null ? (
              <span className="block" aria-hidden>
                —
              </span>
            ) : page.view.folder ? (
              <span className="block truncate" title={page.view.folder}>
                {t("trayApps.folder", { folder: page.view.folder })}
              </span>
            ) : (
              <span className="block">{t("trayApps.noFolder")}</span>
            )}
          </footer>
        </section>

        <section className="border-border flex min-h-0 flex-col overflow-hidden rounded-xl border">
          <header className="border-border space-y-0.5 border-b px-4 py-2">
            <h2 className="text-sm font-semibold">{t("trayApps.preview.title")}</h2>
            <p className="text-muted-foreground text-xs">{t("trayApps.preview.description")}</p>
          </header>
          <div className="min-h-0 flex-1 p-3">
            {firstLoad ? (
              <div
                aria-busy="true"
                className="border-border flex h-full flex-col gap-2 rounded-md border p-3"
              >
                <Skeleton className="h-5 w-24" />
                {[0, 1, 2, 3].map((row) => (
                  <Skeleton key={row} className="h-8 w-full rounded-sm" />
                ))}
              </div>
            ) : page.loadError && page.view === null ? (
              <div
                role="alert"
                className="text-foreground flex h-full flex-col items-start gap-2 text-xs"
              >
                <span className="flex items-start gap-1.5 break-words">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
                  {t("trayApps.loadFailed")} {page.loadError}
                </span>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={page.loading}
                  onClick={() => void page.refresh()}
                >
                  {t("trayApps.refresh")}
                </Button>
              </div>
            ) : page.view ? (
              <TrayMenuPreview
                curated={page.curated}
                totalApps={page.view.apps.length}
                onLaunch={(app) => void launch(app)}
              />
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
}

/** One app in the list: reorder it, pin it, hide it, or open it to check it runs. */
function SettingsRow({
  app,
  pinned,
  hidden,
  launching,
  sortDisabled,
  onTogglePin,
  onToggleHide,
  onLaunch,
}: {
  app: TrayApp;
  pinned: boolean;
  hidden: boolean;
  launching: boolean;
  sortDisabled: boolean;
  onTogglePin: () => void;
  onToggleHide: () => void;
  onLaunch: () => void;
}) {
  const { t } = useAppTranslation();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: app.id,
    disabled: sortDisabled,
  });
  const pinLabel = pinned
    ? t("trayApps.action.unpinNamed", { name: app.displayName })
    : t("trayApps.action.pinNamed", { name: app.displayName });
  const hideLabel = hidden
    ? t("trayApps.action.showNamed", { name: app.displayName })
    : t("trayApps.action.hideNamed", { name: app.displayName });

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        "border-border/60 bg-background flex items-center gap-2 border-b px-2 py-1.5 last:border-b-0",
        isDragging && "bg-card relative z-10 opacity-65"
      )}
    >
      <button
        type="button"
        aria-label={t("trayApps.action.drag")}
        title={sortDisabled ? t("trayApps.action.dragDisabled") : t("trayApps.action.drag")}
        disabled={sortDisabled}
        {...attributes}
        {...listeners}
        className={cn(
          "text-muted-foreground hover:text-foreground focus-visible:outline-foreground inline-flex size-6 shrink-0 touch-none items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2",
          sortDisabled ? "cursor-not-allowed opacity-40" : "cursor-grab active:cursor-grabbing"
        )}
      >
        <GripVertical className="size-4" />
      </button>

      <button
        type="button"
        onClick={onLaunch}
        title={t("trayApps.action.launch", { name: app.displayName })}
        disabled={launching}
        className="hover:bg-accent hover:text-accent-foreground active:bg-accent/80 focus-visible:outline-foreground flex min-w-0 flex-1 items-center gap-3 rounded-md px-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-progress"
      >
        <TrayAppIcon app={app} size={28} />
        <span
          className={cn(
            "truncate text-sm font-medium",
            hidden && "decoration-muted-foreground/40 line-through"
          )}
        >
          {app.displayName}
        </span>
      </button>

      <Button
        variant="ghost"
        size="icon-sm"
        onClick={onTogglePin}
        aria-pressed={pinned}
        aria-label={pinLabel}
        title={pinLabel}
        className={cn(pinned && "text-amber-600 dark:text-amber-400")}
      >
        <Pin className={cn("size-4", pinned && "fill-current")} aria-hidden />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={onToggleHide}
        aria-label={hideLabel}
        title={hideLabel}
      >
        {hidden ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </Button>
    </div>
  );
}

function EmptyState({ query, folder }: { query: string; folder: string }) {
  const { t } = useAppTranslation();

  return (
    <div className="text-muted-foreground flex h-full flex-col items-center justify-center gap-1 px-6 py-12 text-center">
      <p className="text-sm">
        {query ? t("trayApps.empty.search", { query }) : t("trayApps.empty.none")}
      </p>
      {!query && (
        <p className="text-muted-foreground text-xs leading-relaxed">
          {folder ? t("trayApps.empty.hint", { folder }) : t("trayApps.noFolder")}
        </p>
      )}
    </div>
  );
}
