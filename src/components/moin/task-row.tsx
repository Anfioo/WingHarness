// Adapted from moin (MIT), https://github.com/exxvius/moin at 79e7587.
// See `src-tauri/moin-core/UPSTREAM.md` for the porting record.

import { useEffect, useId, useRef } from "react";
import {
  ArrowDown,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  FolderInput,
  FolderOpen,
  LoaderCircle,
  MoreHorizontal,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  TriangleAlert,
  X,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import type { MoinCategory, MoinTask, MoinTaskProgress, MoinTaskStatus } from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAppTranslation } from "@/hooks/use-app-translation";
import {
  formatBytes,
  formatDate,
  formatEta,
  formatPercent,
  formatSpeed,
  percent,
} from "@/lib/moin/format";
import { cn } from "@/lib/utils";
import type { TaskActionHandlers } from "./task-context-menu";
import { SegmentBar, segmentShare } from "./segment-bar";

/**
 * One row of the download list.
 *
 * Column order matches the table header in `task-list.tsx` and switches on the
 * list's own width rather than the window: narrow shows name, status and a
 * one-line progress summary; medium adds progress and speed; wide shows every
 * column and moves the rest to the expanded panel. The row itself is a plain
 * container — the disclosure button, checkbox and action buttons are siblings,
 * so no interactive control is nested inside another button.
 */
export const ROW_GRID =
  "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 " +
  "@min-[40rem]:grid-cols-[auto_minmax(0,1fr)_5.5rem_4.5rem_5rem_4.5rem] " +
  "@min-[60rem]:grid-cols-[auto_minmax(0,1fr)_5.5rem_4.5rem_5.75rem_5rem_4.25rem_7.25rem_4.5rem]";

export const STATUS_KEYS: Record<MoinTaskStatus, string> = {
  queued: "moin.status.queued",
  connecting: "moin.status.connecting",
  downloading: "moin.status.downloading",
  paused: "moin.status.paused",
  moving: "moin.status.moving",
  completed: "moin.status.completed",
  failed: "moin.status.failed",
  canceled: "moin.status.canceled",
};

const STATUS_ICONS: Record<MoinTaskStatus, LucideIcon> = {
  queued: Clock,
  connecting: LoaderCircle,
  downloading: ArrowDown,
  paused: Pause,
  moving: FolderInput,
  completed: CheckCircle2,
  failed: TriangleAlert,
  canceled: XCircle,
};

const STATUS_TONES: Record<MoinTaskStatus, string> = {
  queued: "text-muted-foreground",
  connecting: "text-muted-foreground",
  downloading: "text-muted-foreground",
  paused: "text-muted-foreground",
  moving: "text-muted-foreground",
  completed: "text-emerald-700 dark:text-emerald-400",
  failed: "text-foreground",
  canceled: "text-muted-foreground",
};

/** Statuses the engine still owns a transfer for. */
const ACTIVE_STATUSES: MoinTaskStatus[] = ["queued", "connecting", "downloading", "moving"];

export function isActiveStatus(status: MoinTaskStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

// Capability gates. They mirror the engine state machine: an action offered for
// a status the engine rejects would only surface as a `conflict` toast.

export function canPause(task: MoinTask): boolean {
  return task.status === "queued" || task.status === "connecting" || task.status === "downloading";
}

export function canResume(task: MoinTask): boolean {
  return task.status === "paused";
}

export function canRetry(task: MoinTask): boolean {
  return task.status === "failed" || task.status === "canceled";
}

export function canCancel(task: MoinTask): boolean {
  return (
    task.status === "queued" ||
    task.status === "connecting" ||
    task.status === "downloading" ||
    task.status === "paused"
  );
}

export function canReveal(task: MoinTask): boolean {
  return task.status === "completed";
}

/** Only a task the engine no longer owns can be deleted from the list. */
export function canDelete(task: MoinTask): boolean {
  return !isActiveStatus(task.status);
}

const ROW_FOCUS =
  "focus-visible:ring-0 focus-visible:border-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground";

/** Native checkbox with an indeterminate state, used by the row and the header. */
export function SelectionCheckbox({
  checked,
  indeterminate = false,
  onCheckedChange,
  label,
}: {
  checked: boolean;
  indeterminate?: boolean;
  onCheckedChange: (next: boolean) => void;
  label: string;
}) {
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);

  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      aria-label={label}
      onChange={(event) => onCheckedChange(event.target.checked)}
      onClick={(event) => event.stopPropagation()}
      className="border-input accent-primary focus-visible:outline-foreground size-4 shrink-0 cursor-pointer rounded border focus-visible:outline-2 focus-visible:outline-offset-2"
    />
  );
}

function StatusPill({ status, className }: { status: MoinTaskStatus; className?: string }) {
  const { t } = useAppTranslation();
  const Icon = STATUS_ICONS[status];
  return (
    <span
      className={cn(
        "bg-muted text-foreground inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
        className
      )}
    >
      <Icon aria-hidden className={cn("size-3 shrink-0", STATUS_TONES[status])} />
      {t(STATUS_KEYS[status])}
    </span>
  );
}

export interface TaskRowProps {
  task: MoinTask;
  progress?: MoinTaskProgress;
  category?: MoinCategory;
  categories: MoinCategory[];
  selected: boolean;
  expanded: boolean;
  onToggleSelect: (id: string) => void;
  onToggleExpand: (id: string) => void;
  handlers: TaskActionHandlers;
}

export function TaskRow({
  task,
  progress,
  category,
  categories,
  selected,
  expanded,
  onToggleSelect,
  onToggleExpand,
  handlers,
}: TaskRowProps) {
  const { t } = useAppTranslation();
  const detailId = useId();
  const received = progress?.received ?? task.received;
  const total = progress?.total ?? task.total;
  const completion = percent(received, total);
  // Live figures only exist while the engine is transferring; a completed or
  // paused task keeps its last tick in `progress`, so the status gates them.
  const live = isActiveStatus(task.status) && progress !== undefined;
  const pausable = canPause(task);
  const resumable = canResume(task);
  const deletable = canDelete(task);
  const speed = live ? formatSpeed(progress.speed) : "—";
  const eta =
    live && progress.total !== null
      ? formatEta(Math.max(0, progress.total - progress.received), progress.speed)
      : "—";
  const averageSpeed =
    task.active_ms > 0 ? formatSpeed(task.received / (task.active_ms / 1000)) : "—";
  const backendLabel =
    task.backend === "embedded"
      ? t("moin.backend.embedded")
      : task.backend === "aria2"
        ? t("moin.backend.aria2")
        : task.backend;
  const narrowSummary =
    completion !== null
      ? `${formatPercent(completion)} · ${formatBytes(received)} / ${formatBytes(total)}`
      : received > 0
        ? t("moin.task.summaryUnknown", { received: formatBytes(received) })
        : task.url;

  return (
    <div
      className={cn(
        "border-b transition-colors last:border-b-0",
        selected ? "bg-primary/5" : "hover:bg-accent/40"
      )}
    >
      <div
        className={cn(ROW_GRID, "cursor-pointer px-3 py-2")}
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest("button, input, a")) return;
          onToggleExpand(task.id);
        }}
      >
        <SelectionCheckbox
          checked={selected}
          onCheckedChange={() => onToggleSelect(task.id)}
          label={task.filename}
        />

        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className={cn("-ml-1 shrink-0", ROW_FOCUS)}
              aria-expanded={expanded}
              aria-controls={detailId}
              aria-label={
                expanded
                  ? t("moin.task.collapseNamed", { name: task.filename })
                  : t("moin.task.expandNamed", { name: task.filename })
              }
              data-moin-expand={task.id}
              onClick={(event) => {
                event.stopPropagation();
                onToggleExpand(task.id);
              }}
            >
              {expanded ? <ChevronDown /> : <ChevronRight />}
            </Button>
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: category?.color || "var(--color-muted-foreground)" }}
            />
            <span className="min-w-0 truncate text-sm font-medium" title={task.filename}>
              {task.filename}
            </span>
            {backendLabel && (
              <Badge variant="outline" className="hidden shrink-0 @min-[68rem]:inline-flex">
                {backendLabel}
              </Badge>
            )}
            <StatusPill status={task.status} className="@min-[40rem]:hidden" />
          </div>
          <p
            className="text-muted-foreground hidden truncate text-xs @min-[40rem]:block"
            title={task.url}
          >
            {task.url}
          </p>
          <p
            className="text-muted-foreground truncate text-xs tabular-nums @min-[40rem]:hidden"
            title={task.url}
          >
            {narrowSummary}
          </p>
        </div>

        <div className="hidden @min-[40rem]:block">
          <StatusPill status={task.status} />
        </div>

        <div className="text-muted-foreground hidden text-right text-xs tabular-nums @min-[40rem]:block">
          {completion === null ? "—" : formatPercent(completion)}
        </div>

        <div
          className="text-muted-foreground hidden truncate text-right text-xs tabular-nums @min-[60rem]:block"
          title={`${formatBytes(received)} / ${formatBytes(total)}`}
        >
          {formatBytes(received)} / {formatBytes(total)}
        </div>

        <div className="text-muted-foreground hidden text-right text-xs tabular-nums @min-[40rem]:block">
          {speed}
        </div>

        <div className="text-muted-foreground hidden text-right text-xs tabular-nums @min-[60rem]:block">
          {eta}
        </div>

        <div
          className="text-muted-foreground hidden truncate text-right text-xs tabular-nums @min-[60rem]:block"
          title={formatDate(task.created_at)}
        >
          {formatDate(task.created_at)}
        </div>

        <div className="flex items-center justify-end gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className={ROW_FOCUS}
            disabled={!pausable && !resumable}
            aria-label={pausable ? t("moin.action.pause") : t("moin.action.resume")}
            onClick={(event) => {
              event.stopPropagation();
              if (pausable) handlers.onPause(task);
              else if (resumable) handlers.onResume(task);
            }}
          >
            {pausable ? <Pause /> : <Play />}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className={ROW_FOCUS}
                aria-label={t("moin.task.moreActions")}
                onClick={(event) => event.stopPropagation()}
              >
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-56"
              onClick={(event) => event.stopPropagation()}
            >
              <DropdownMenuItem disabled={!resumable} onSelect={() => handlers.onResume(task)}>
                <Play />
                {t("moin.action.resume")}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!pausable} onSelect={() => handlers.onPause(task)}>
                <Pause />
                {t("moin.action.pause")}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!canRetry(task)} onSelect={() => handlers.onRetry(task)}>
                <RotateCcw />
                {t("moin.action.retry")}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!canCancel(task)}
                onSelect={() => handlers.onCancel(task)}
              >
                <X />
                {t("moin.action.cancel")}
              </DropdownMenuItem>

              <DropdownMenuSeparator />

              <DropdownMenuItem
                disabled={!canReveal(task)}
                onSelect={() => handlers.onReveal(task)}
              >
                <FolderOpen />
                {t("moin.action.reveal")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => handlers.onCopyUrl(task)}>
                <Copy />
                {t("moin.action.copyUrl")}
              </DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger disabled={!deletable}>
                  <FolderInput />
                  {t("moin.action.moveToCategory")}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-52">
                  <DropdownMenuItem onSelect={() => handlers.onMoveToCategory(task, null)}>
                    {t("moin.add.autoCategory")}
                  </DropdownMenuItem>
                  {categories.map((entry) => (
                    <DropdownMenuItem
                      key={entry.id}
                      disabled={task.category === entry.id}
                      onSelect={() => handlers.onMoveToCategory(task, entry.id)}
                    >
                      <span
                        aria-hidden
                        className="size-2 rounded-full"
                        style={{ backgroundColor: entry.color || "var(--color-muted-foreground)" }}
                      />
                      {entry.name}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>

              <DropdownMenuSeparator />

              <DropdownMenuItem
                variant="destructive"
                disabled={!deletable}
                onSelect={() => handlers.onDelete(task)}
              >
                <Trash2 />
                {t("moin.action.delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {progress && task.status !== "completed" && (
        <div className="px-3 pb-2">
          <SegmentBar progress={progress} status={task.status} label={task.filename} />
        </div>
      )}

      {expanded && (
        <dl
          id={detailId}
          className="text-muted-foreground grid min-w-0 gap-1.5 px-3 pb-3 text-xs @min-[40rem]:grid-cols-[auto_minmax(0,1fr)] @min-[40rem]:gap-x-3"
        >
          <dt className="font-medium">{t("moin.task.filename")}</dt>
          <dd className="min-w-0">
            <span
              tabIndex={0}
              className="text-foreground focus-visible:outline-foreground block rounded-sm break-words select-text focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              {task.filename}
            </span>
          </dd>

          <dt className="font-medium">{t("moin.task.link")}</dt>
          <dd className="min-w-0">
            <span
              tabIndex={0}
              className="text-foreground focus-visible:outline-foreground block rounded-sm break-all select-text focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              {task.url}
            </span>
          </dd>

          <dt className="font-medium">{t("moin.task.path")}</dt>
          <dd className="text-foreground min-w-0 break-all">{task.dest}</dd>

          {task.error && (
            <>
              <dt className="font-medium">{t("moin.task.error")}</dt>
              <dd className="text-foreground flex min-w-0 items-start gap-1.5">
                <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                <span className="min-w-0 break-words">{task.error}</span>
              </dd>
            </>
          )}

          <dt className="font-medium">{t("moin.task.category")}</dt>
          <dd className="text-foreground">{category?.name ?? "—"}</dd>

          <dt className="font-medium">{t("moin.task.backend")}</dt>
          <dd className="text-foreground">{backendLabel ?? "—"}</dd>

          <dt className="font-medium">{t("moin.task.size")}</dt>
          <dd className="text-foreground tabular-nums">
            {formatBytes(received)} / {formatBytes(total)}
          </dd>

          <dt className="font-medium">{t("moin.task.addedAt")}</dt>
          <dd className="text-foreground tabular-nums">{formatDate(task.created_at)}</dd>

          <dt className="font-medium">{t("moin.task.eta")}</dt>
          <dd className="text-foreground tabular-nums">{eta}</dd>

          <dt className="font-medium">{t("moin.task.avgSpeed")}</dt>
          <dd className="text-foreground tabular-nums">{averageSpeed}</dd>

          {progress && progress.segments.length > 1 && (
            <>
              <dt className="font-medium">{t("moin.progress.segments")}</dt>
              <dd className="text-foreground min-w-0">
                <ul className="space-y-0.5 tabular-nums">
                  {progress.segments.map((segment, index) => (
                    <li key={`${segment.start}-${segment.end}`}>
                      {t("moin.task.segmentTooltip", {
                        index: index + 1,
                        percent: formatPercent(segmentShare(segment)),
                      })}
                    </li>
                  ))}
                </ul>
              </dd>
            </>
          )}
        </dl>
      )}
    </div>
  );
}
