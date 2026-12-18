// Ported from Argus (https://github.com/Ray-lea/Argus), AGPL-3.0-or-later.
// See docs/UPSTREAM_PROJECTS.md for the porting record.

// The processes tab: the three views over one snapshot subscription, the
// detail sheet, and the confirmations behind the destructive actions.

import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { getName } from "@tauri-apps/api/app";
import { AlertCircle } from "lucide-react";
import { toast } from "sonner";
import { argusErrorKey, type ArgusError, type Priority, type ProcessRow } from "@/commands";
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
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useTaskManager } from "@/hooks/use-task-manager";
import { applicationKey, procKey, processLabel } from "@/lib/task-manager/process-identity";
import {
  pushProcessHistory,
  processSamples,
  type ProcessHistory,
} from "@/lib/task-manager/process-history";
import {
  buildProcessRows,
  countDescendants,
  DEFAULT_PROCESS_SORT,
  type ProcessSort,
  type ProcessTableRow,
  type ProcessView,
} from "@/lib/task-manager/process-sections";
import { ProcessDetailPanel } from "@/components/task-manager/process-detail-panel";
import { ProcessTable, type ProcessTableHandle } from "@/components/task-manager/process-table";
import { ProcessToolbar } from "@/components/task-manager/process-toolbar";
import { ProcessVitals } from "@/components/task-manager/process-vitals";
import {
  clampDetailWidth,
  DETAIL_WIDTH_DEFAULT,
  DETAIL_WIDTH_MAX,
  DETAIL_WIDTH_MIN,
} from "@/components/task-manager/process-splitter";
import type { ProcessActions } from "@/components/task-manager/process-context-menu";
import { cn } from "@/lib/utils";

type PendingAction =
  | { kind: "kill"; process: ProcessRow }
  | { kind: "killTree"; process: ProcessRow; count: number }
  | { kind: "realtime"; process: ProcessRow };

const SKELETON_ROWS = 10;
/** The table keeps this much room beside the detail panel before replacing it. */
const MIN_LIST_WIDTH = 560;
const SIDE_BY_SIDE_MIN = MIN_LIST_WIDTH + DETAIL_WIDTH_MIN;

function toggleInSet(current: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(current);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

function ProcessSkeleton() {
  return (
    <div className="border-border bg-card flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border">
      <div className="bg-muted/40 h-8 shrink-0 border-b" />
      <div className="flex flex-col">
        {Array.from({ length: SKELETON_ROWS }, (_, index) => (
          <div key={index} className="border-border/50 flex h-8 items-center gap-3 border-b px-3">
            <Skeleton className="h-3 w-40" />
            <Skeleton className="h-3 w-10" />
            <Skeleton className="h-3 w-14" />
            <Skeleton className="h-3 w-16" />
            <Skeleton className="ml-auto h-3 w-24" />
          </div>
        ))}
      </div>
    </div>
  );
}

function ProcessEmpty({
  icon,
  title,
  body,
  action,
}: {
  icon: ReactNode;
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className="border-border bg-card flex min-h-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border px-6 py-12 text-center">
      <div className="text-muted-foreground">{icon}</div>
      <p className="text-sm font-medium">{title}</p>
      <p className="text-muted-foreground max-w-md text-xs">{body}</p>
      {action}
    </div>
  );
}

export function ProcessesTab() {
  const { t } = useAppTranslation();
  const page = useTaskManager();
  const snapshot = page.snapshot;
  const processes = useMemo(() => snapshot?.processes ?? [], [snapshot]);

  const [view, setView] = useState<ProcessView>("apps");
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [sort, setSort] = useState<ProcessSort>(DEFAULT_PROCESS_SORT);
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [collapsedNodes, setCollapsedNodes] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [detailWidth, setDetailWidth] = useState(DETAIL_WIDTH_DEFAULT);
  const [processHistory, setProcessHistory] = useState<ProcessHistory>(() => new Map());
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [showOverview, setShowOverview] = useState(false);
  const [revealNotice, setRevealNotice] = useState<{ pid: number; query: string } | null>(null);
  const [pendingRevealKey, setPendingRevealKey] = useState<string | null>(null);
  const [selfNames, setSelfNames] = useState<ReadonlySet<string>>(
    () => new Set(["wingharness", "wingharness.exe"])
  );
  const tableRef = useRef<ProcessTableHandle>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  // Kept in a ref so the row actions keep one identity across snapshots.
  const processesRef = useRef(processes);
  useLayoutEffect(() => {
    processesRef.current = processes;
  }, [processes]);

  // The hook reports a failed action through `error` rather than rejecting, so
  // the toast helper reads the newest value after the state update lands.
  const errorRef = useRef<ArgusError | null>(null);
  useLayoutEffect(() => {
    errorRef.current = page.error;
  }, [page.error]);

  // Measure the table/detail area, so the panel can yield when space is tight.
  useLayoutEffect(() => {
    const element = splitRef.current;
    if (!element) return;
    const update = (width: number) => setContainerWidth(width);
    const rect = element.getBoundingClientRect();
    update(rect.width);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) update(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // This app's own executable, so its process is never ended from here.
  useEffect(() => {
    let cancelled = false;
    void getName()
      .then((name) => {
        if (!cancelled) setSelfNames(new Set([name, `${name}.exe`]));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const showNetwork = snapshot?.processNetwork ?? false;
  const effectiveSort: ProcessSort =
    !showNetwork && sort.key === "net" ? DEFAULT_PROCESS_SORT : sort;

  const rows = useMemo(
    () =>
      buildProcessRows(processes, {
        view,
        sort: effectiveSort,
        query: deferredQuery,
        expandedGroups,
        collapsedNodes,
      }),
    [processes, view, effectiveSort, deferredQuery, expandedGroups, collapsedNodes]
  );

  const selectedProcess = useMemo(
    () =>
      selectedKey ? (processes.find((process) => procKey(process) === selectedKey) ?? null) : null,
    [processes, selectedKey]
  );

  // The network column can disappear when the service stops; never sort by a
  // column that is no longer shown.
  useEffect(() => {
    if (!showNetwork && sort.key === "net") setSort(DEFAULT_PROCESS_SORT);
  }, [showNetwork, sort.key]);

  // One point per frame for every running process; the panel charts the
  // selected one. A paused store stops delivering frames, so the window
  // freezes with the table.
  useEffect(() => {
    if (!snapshot) return;
    setProcessHistory((current) => pushProcessHistory(current, snapshot.processes));
  }, [snapshot]);

  // A snapshot no longer contains the selected process: it exited, and the
  // panel falls back to the hardware overview.
  useEffect(() => {
    if (selectedKey !== null && selectedProcess === null) setSelectedKey(null);
  }, [selectedKey, selectedProcess]);

  // Another tab (connections, history) asked for a PID. Wait for the first
  // frame, then select the newest instance of that PID. A PID that is gone
  // clears any stale selection and says so instead of showing old details.
  const { revealPid, clearReveal } = page;
  useEffect(() => {
    if (revealPid === null || processes.length === 0) return;
    const matches = processes.filter((process) => process.pid === revealPid);
    if (matches.length === 0) {
      setSelectedKey(null);
      setPendingRevealKey(null);
      toast.error(t("taskManager.process.revealExited", { pid: revealPid }));
      clearReveal();
      return;
    }
    const newest = matches.reduce((best, candidate) =>
      candidate.createTime > best.createTime ? candidate : best
    );
    const key = procKey(newest);

    if (query !== "") {
      setRevealNotice({ pid: revealPid, query });
      setQuery("");
    } else {
      setRevealNotice(null);
    }

    if (view === "tree") {
      const byPid = new Map<number, ProcessRow>();
      for (const process of processes) {
        if (!byPid.has(process.pid)) byPid.set(process.pid, process);
      }
      const ancestors: string[] = [];
      const seen = new Set<string>();
      let current: ProcessRow | null = newest;
      while (current) {
        const parent = byPid.get(current.ppid);
        if (!parent || parent.pid === current.pid || parent.createTime > current.createTime) break;
        const parentKey = procKey(parent);
        if (seen.has(parentKey)) break;
        seen.add(parentKey);
        ancestors.push(parentKey);
        current = parent;
      }
      if (ancestors.length > 0) {
        setCollapsedNodes((currentKeys) => {
          const next = new Set(currentKeys);
          let changed = false;
          for (const ancestor of ancestors) {
            if (next.delete(ancestor)) changed = true;
          }
          return changed ? next : currentKeys;
        });
      }
    } else if (view === "apps") {
      const groupKey = applicationKey(newest);
      setExpandedGroups((currentGroups) => {
        if (currentGroups.has(groupKey)) return currentGroups;
        const next = new Set(currentGroups);
        next.add(groupKey);
        return next;
      });
    }

    setSelectedKey(key);
    setPendingRevealKey(key);
    clearReveal();
  }, [revealPid, processes, clearReveal, query, view, t]);

  const revealRowReady =
    pendingRevealKey !== null &&
    rows.some((row) => row.key === pendingRevealKey && row.kind === "process");

  // Once the revealed row exists, move the grid focus and scroll to it once.
  useEffect(() => {
    if (!pendingRevealKey || !revealRowReady) return;
    const frame = requestAnimationFrame(() => {
      tableRef.current?.focusRow(pendingRevealKey);
      setPendingRevealKey(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingRevealKey, revealRowReady, rows]);

  const runAction = useCallback(
    async (action: () => Promise<void>, success: string) => {
      await action();
      // Let the hook's setError (or setError(null)) commit before reading it.
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 0);
      });
      const failure = errorRef.current;
      if (failure) toast.error(t(argusErrorKey(failure.code)));
      else toast.success(success);
    },
    [t]
  );

  const { killProcess, killTree, setPriority, setEfficiency, refresh, setPaused, paused } = page;

  // A tree kill can end the root and leave protected children alive, so the
  // toast follows the report instead of assuming every child is gone.
  const runTreeAction = useCallback(
    async (process: ProcessRow) => {
      const name = processLabel(process);
      const report = await killTree(process.pid, process.createTime);
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 0);
      });
      const failure = errorRef.current;
      if (failure) {
        toast.error(t(argusErrorKey(failure.code)));
        return;
      }
      const children = Math.max((report?.terminated ?? 1) - 1, 0);
      if (report && report.failed > 0) {
        toast.warning(
          t("taskManager.toast.killTreePartial", {
            name,
            count: children,
            failed: report.failed,
          })
        );
        return;
      }
      toast.success(t("taskManager.toast.killTreeDone", { name, count: children }));
    },
    [killTree, t]
  );

  const requestKill = useCallback((process: ProcessRow) => {
    setPending({ kind: "kill", process });
  }, []);

  const requestKillTree = useCallback((process: ProcessRow) => {
    setPending({
      kind: "killTree",
      process,
      count: countDescendants(processesRef.current, process),
    });
  }, []);

  const requestRealtime = useCallback((process: ProcessRow) => {
    setPending({ kind: "realtime", process });
  }, []);

  const applyPriority = useCallback(
    (process: ProcessRow, priority: Priority) => {
      const name = processLabel(process);
      void runAction(
        () => setPriority(process.pid, process.createTime, priority),
        t("taskManager.toast.priorityDone", {
          name,
          priority: t(`taskManager.details.priority.${priority}`),
        })
      );
    },
    [runAction, setPriority, t]
  );

  const applyEfficiency = useCallback(
    (process: ProcessRow, on: boolean) => {
      const name = processLabel(process);
      void runAction(
        () => setEfficiency(process.pid, process.createTime, on),
        t(on ? "taskManager.toast.efficiencyOn" : "taskManager.toast.efficiencyOff", { name })
      );
    },
    [runAction, setEfficiency, t]
  );

  const serviceReady = page.service?.state === "running";

  const actions = useMemo<ProcessActions>(
    () => ({
      serviceReady,
      selfNames,
      onRequestKill: requestKill,
      onRequestKillTree: requestKillTree,
      onSetPriority: applyPriority,
      onRequestRealtime: requestRealtime,
      onSetEfficiency: applyEfficiency,
    }),
    [
      serviceReady,
      selfNames,
      requestKill,
      requestKillTree,
      applyPriority,
      requestRealtime,
      applyEfficiency,
    ]
  );

  const toggleRow = useCallback((row: ProcessTableRow) => {
    if (row.kind === "group") setExpandedGroups((current) => toggleInSet(current, row.key));
    else setCollapsedNodes((current) => toggleInSet(current, row.key));
  }, []);

  const selectRow = useCallback((row: ProcessTableRow) => {
    if (row.kind !== "process") return;
    setSelectedKey(row.key);
  }, []);

  const handleQueryChange = useCallback((next: string) => {
    setQuery(next);
    setRevealNotice(null);
  }, []);

  const restoreFilter = () => {
    if (!revealNotice) return;
    setQuery(revealNotice.query);
    setRevealNotice(null);
  };

  const closeDetail = useCallback(() => {
    const closingKey = selectedKey;
    if (selectedKey !== null) setSelectedKey(null);
    else setShowOverview(false);
    requestAnimationFrame(() => {
      if (closingKey) tableRef.current?.focusRow(closingKey);
      else tableRef.current?.focusActive();
    });
  }, [selectedKey]);

  const confirmPending = () => {
    const target = pending;
    setPending(null);
    if (!target) return;
    const process = target.process;
    const name = processLabel(process);
    if (target.kind === "kill") {
      void runAction(
        () => killProcess(process.pid, process.createTime),
        t("taskManager.toast.killDone", { name })
      );
      return;
    }
    if (target.kind === "killTree") {
      void runTreeAction(process);
      return;
    }
    void runAction(
      () => setPriority(process.pid, process.createTime, "realtime"),
      t("taskManager.toast.priorityDone", {
        name,
        priority: t("taskManager.details.priority.realtime"),
      })
    );
  };

  const sideBySide = containerWidth === 0 || containerWidth >= SIDE_BY_SIDE_MIN;
  const maxDetailWidth = sideBySide
    ? Math.min(DETAIL_WIDTH_MAX, Math.max(DETAIL_WIDTH_MIN, containerWidth - MIN_LIST_WIDTH))
    : DETAIL_WIDTH_MIN;
  const panelVisible = selectedProcess !== null || showOverview;
  const effectiveDetailWidth = Math.min(detailWidth, maxDetailWidth);

  return (
    <div className="short:gap-2 flex h-full min-h-0 flex-col gap-3 overflow-y-auto">
      <ProcessVitals />

      <ProcessToolbar
        active={page.activeTab === "processes"}
        query={query}
        onQueryChange={handleQueryChange}
        view={view}
        onViewChange={setView}
        sort={effectiveSort}
        onSortChange={setSort}
        showNetwork={showNetwork}
        paused={paused}
        onTogglePaused={() => setPaused(!paused)}
        onRefresh={refresh}
        overviewOpen={showOverview}
        onToggleOverview={() => setShowOverview((current) => !current)}
        processCount={processes.length}
        serviceReady={serviceReady}
      />

      {revealNotice && (
        <div
          role="status"
          className="border-border bg-muted/40 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs"
        >
          <span className="min-w-0 break-words">
            {t("taskManager.process.revealedNotice", { pid: revealNotice.pid })}
          </span>
          <Button variant="outline" size="xs" onClick={restoreFilter}>
            {t("taskManager.process.restoreFilter")}
          </Button>
        </div>
      )}

      <div ref={splitRef} className="flex min-h-40 flex-1 gap-2">
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col",
            !sideBySide && panelVisible && "hidden"
          )}
        >
          {!snapshot && page.loading ? (
            <ProcessSkeleton />
          ) : !snapshot && page.error ? (
            <ProcessEmpty
              icon={<AlertCircle className="size-6" />}
              title={t("taskManager.process.error.title")}
              body={t(argusErrorKey(page.error.code))}
              action={
                <Button variant="outline" size="sm" onClick={() => void refresh()}>
                  {t("taskManager.actions.refresh")}
                </Button>
              }
            />
          ) : snapshot && processes.length === 0 ? (
            <ProcessEmpty
              icon={<AlertCircle className="size-6" />}
              title={t("taskManager.process.empty.title")}
              body={t("taskManager.empty.processes")}
            />
          ) : rows.length === 0 ? (
            <ProcessEmpty
              icon={<AlertCircle className="size-6" />}
              title={t("taskManager.process.noMatch.title")}
              body={t("taskManager.process.noMatch.body", { query: deferredQuery.trim() })}
              action={
                <Button variant="outline" size="sm" onClick={() => handleQueryChange("")}>
                  {t("taskManager.process.search.clear")}
                </Button>
              }
            />
          ) : (
            <ProcessTable
              ref={tableRef}
              rows={rows}
              selectedKey={selectedKey}
              showNetwork={showNetwork}
              sort={effectiveSort}
              actions={actions}
              onSortChange={setSort}
              onSelect={selectRow}
              onToggle={toggleRow}
            />
          )}
        </div>

        {panelVisible && (
          <ProcessDetailPanel
            process={selectedProcess}
            processNetwork={showNetwork}
            actions={actions}
            samples={selectedKey ? processSamples(processHistory, selectedKey) : []}
            width={effectiveDetailWidth}
            maxWidth={maxDetailWidth}
            narrow={!sideBySide}
            onWidthChange={(width) => setDetailWidth(clampDetailWidth(width, maxDetailWidth))}
            onBack={closeDetail}
            onClose={closeDetail}
          />
        )}
      </div>

      <AlertDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPending(null);
            requestAnimationFrame(() => tableRef.current?.focusActive());
          }
        }}
      >
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[minmax(0,1fr)_auto] overflow-hidden">
          <AlertDialogHeader className="min-h-0 overflow-y-auto">
            <AlertDialogTitle className="break-words">
              {pending?.kind === "killTree"
                ? t("taskManager.confirm.treeTitle")
                : pending?.kind === "realtime"
                  ? t("taskManager.confirm.priorityTitle")
                  : t("taskManager.confirm.killTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription className="[overflow-wrap:anywhere] break-words">
              {pending?.kind === "killTree"
                ? t("taskManager.confirm.treeBody", {
                    name: processLabel(pending.process),
                    pid: pending.process.pid,
                    count: pending.count,
                  })
                : pending?.kind === "realtime"
                  ? t("taskManager.confirm.priorityBody", {
                      name: processLabel(pending.process),
                    })
                  : pending
                    ? t("taskManager.confirm.killBody", {
                        name: processLabel(pending.process),
                        pid: pending.process.pid,
                      })
                    : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("taskManager.actions.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={confirmPending}
            >
              {pending?.kind === "killTree"
                ? t("taskManager.actions.killTree")
                : pending?.kind === "realtime"
                  ? t("taskManager.confirm.priorityConfirm")
                  : t("taskManager.actions.kill")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
