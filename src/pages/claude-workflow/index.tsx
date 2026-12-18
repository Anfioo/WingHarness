/**
 * The workflow view: one conversation family at a time, drawn as a tree.
 *
 * The rail on the left lists the projects with a family and, under each, the
 * families themselves — the conversation everything was copied from. Picking one
 * draws it: the trunk in full, a fork merged into the trunk up to the message it
 * branches from and then leaving with what it has of its own, and a clone as a
 * line beside the conversation it was copied from.
 *
 * Nothing here talks to the model, and nothing is stored: the relationships come
 * from the app's own data directory, the turns from the session files, and every
 * conversation on the board opens in the history viewer, where the messages are.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Copy,
  GitFork,
  History,
  PanelLeft,
  RefreshCw,
  Users,
  X,
} from "lucide-react";
import {
  listClaudeFamilies,
  loadClaudeFamily,
  type ClaudeFamilyGraph,
  type ClaudeFamilySummary,
  type ClaudeWorkflowSession,
} from "@/commands";
import { AppShell } from "@/components/app-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useRouter } from "@/lib/router";
import { formatHistoryTime } from "../claude-chat/format";
import { useElementWidth } from "../claude-chat/use-width";
import { WorkflowCanvas } from "./canvas";
import { buildWorkflow, type WorkflowNode } from "./graph";
import { FamilyRail, type FamilySelection } from "./rail";

/** How many conversations one list in the panel shows before it says how many
 *  more there are. */
const PANEL_LIST_MAX = 4;
/** The canvas keeps at least one node's width plus margins beside the rail. */
const NAV_INLINE_WIDTH = 700;
/** Wide enough for the permanent detail panel beside the rail and canvas. */
const DETAIL_INLINE_WIDTH = 1040;

/**
 * The family a link pointed at. The history page opens a conversation here with
 * `?project=&session=&title=`, so that opening a family to see its forks does
 * not have to go through the rail.
 */
function selectionFromSearch(search: string): FamilySelection | null {
  const params = new URLSearchParams(search);
  const project = params.get("project");
  const sessionId = params.get("session");
  if (!project || !sessionId) return null;
  return { project, sessionId, title: params.get("title") || sessionId };
}

export default function ClaudeWorkflowPage() {
  const { t } = useAppTranslation();
  const { search, navigate } = useRouter();
  const [families, setFamilies] = useState<ClaudeFamilySummary[] | null>(null);
  const [store, setStore] = useState("");
  const [listError, setListError] = useState("");
  const [selection, setSelection] = useState<FamilySelection | null>(() =>
    selectionFromSearch(search)
  );
  const [loaded, setLoaded] = useState<{
    project: string;
    sessionId: string;
    graph: ClaudeFamilyGraph;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Bumped after a copy or a refresh, so the lists and the board re-read.
  const [token, setToken] = useState(0);
  const [navOpen, setNavOpen] = useState(false);
  const [layoutRef, width] = useElementWidth<HTMLDivElement>();
  const hasWidth = width > 0;
  const navInline = !hasWidth || width >= NAV_INLINE_WIDTH;
  const detailInline = !hasWidth || width >= DETAIL_INLINE_WIDTH;
  const pageRef = useRef<HTMLElement | null>(null);
  const pendingFocusRef = useRef<string | null>(null);
  const lastSelectionKeyRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setListError("");
    listClaudeFamilies()
      .then((view) => {
        if (cancelled) return;
        setFamilies(view.families);
        setStore(view.store);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setFamilies([]);
        setListError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const selectionKey = selection ? `${selection.project}\u0000${selection.sessionId}` : null;
  useEffect(() => {
    if (lastSelectionKeyRef.current === selectionKey) return;
    lastSelectionKeyRef.current = selectionKey;
    setSelectedId(null);
  }, [selectionKey]);

  useEffect(() => {
    if (!selection) {
      setLoaded(null);
      setLoading(false);
      setError("");
      return;
    }
    let cancelled = false;
    const requestProject = selection.project;
    const requestSessionId = selection.sessionId;
    setLoading(true);
    setError("");
    loadClaudeFamily(requestProject, requestSessionId)
      .then((graph) => {
        if (!cancelled) setLoaded({ project: requestProject, sessionId: requestSessionId, graph });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoaded(null);
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selection, token, reloadToken]);

  // A result belongs to the project and session that asked for it; until the
  // matching one arrives the header shows the target, never the old graph.
  const graph =
    selection &&
    loaded &&
    loaded.project === selection.project &&
    loaded.sessionId === selection.sessionId &&
    !loading
      ? loaded.graph
      : null;
  const layout = useMemo(() => (graph ? buildWorkflow(graph) : null), [graph]);
  const selected = useMemo(
    () => layout?.nodes.find((node) => node.id === selectedId) ?? null,
    [layout, selectedId]
  );
  const activeKey = useMemo(
    () =>
      graph
        ? {
            project: graph.sessions[0]?.project ?? selection?.project ?? "",
            sessionId: graph.rootSessionId,
          }
        : null,
    [graph, selection]
  );

  const openSession = useCallback(
    (session: ClaudeWorkflowSession) => {
      const params = new URLSearchParams({
        project: session.project,
        session: session.sessionId,
        title: session.title,
      });
      navigate(`/claude-history?${params.toString()}`);
    },
    [navigate]
  );

  const handleSelect = useCallback((next: FamilySelection) => {
    setSelection(next);
    setNavOpen(false);
  }, []);

  const focusNode = useCallback((id: string) => {
    window.setTimeout(() => {
      const node = pageRef.current?.querySelector<HTMLElement>(
        `[data-workflow-node-id="${CSS.escape(id)}"]`
      );
      node?.focus();
    }, 0);
  }, []);

  const closeDetail = useCallback(() => {
    const id = selectedId;
    pendingFocusRef.current = id;
    setSelectedId(null);
    if (detailInline && id) {
      pendingFocusRef.current = null;
      focusNode(id);
    }
  }, [selectedId, detailInline, focusNode]);

  const detailOpen = selected !== null && !detailInline;

  // Never stack the navigation sheet and the detail sheet on top of each other.
  useEffect(() => {
    if (detailOpen) setNavOpen(false);
  }, [detailOpen]);

  const navTrigger = !navInline ? (
    <SheetTrigger asChild>
      <Button
        variant="outline"
        size="sm"
        className="shrink-0"
        aria-label={t("claudeWorkflow.openFamilies")}
        title={t("claudeWorkflow.openFamilies")}
      >
        <PanelLeft className="size-4" aria-hidden />
        {t("claudeWorkflow.familiesTitle")}
      </Button>
    </SheetTrigger>
  ) : null;

  const rail = (
    <FamilyRail
      families={families}
      store={store}
      loading={families === null}
      error={listError}
      activeKey={activeKey}
      onSelect={navInline ? setSelection : handleSelect}
    />
  );

  const page = (
    <AppShell>
      <section ref={pageRef} className="flex h-full w-full flex-col gap-4">
        <div ref={layoutRef} className="flex min-h-0 flex-1 gap-4">
          {navInline && (
            <aside className="border-border bg-card flex w-72 shrink-0 flex-col overflow-hidden rounded-xl border shadow-sm">
              <div className="border-border flex h-10 shrink-0 items-center gap-2 border-b px-3">
                <GitFork className="text-muted-foreground size-4" aria-hidden />
                <span className="text-sm font-medium">{t("claudeWorkflow.familiesTitle")}</span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="ml-auto"
                  title={t("claudeWorkflow.refresh")}
                  aria-label={t("claudeWorkflow.refresh")}
                  onClick={() => setToken((value) => value + 1)}
                >
                  <RefreshCw className="size-3.5" aria-hidden />
                </Button>
              </div>
              <div className="min-h-0 flex-1 overflow-auto">{rail}</div>
            </aside>
          )}

          <section className="border-border bg-card flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border shadow-sm">
            {selection === null ? (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
                {navTrigger}
                <GitFork className="text-muted-foreground mt-2 size-10" aria-hidden />
                <p className="text-sm font-medium">{t("claudeWorkflow.pickFamily")}</p>
                <p className="text-muted-foreground max-w-md text-xs">
                  {t("claudeWorkflow.emptyHint")}
                </p>
              </div>
            ) : (
              <>
                <div className="border-border @container flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
                  {navTrigger}
                  <History className="text-muted-foreground size-4 shrink-0" aria-hidden />
                  <span className="min-w-0 flex-1 basis-56">
                    <span
                      className="block truncate text-sm font-medium"
                      title={graph?.sessions[0]?.title ?? selection.title}
                    >
                      {graph?.sessions[0]?.title ?? selection.title}
                    </span>
                    <span
                      className="text-muted-foreground block truncate font-mono text-xs"
                      title={selection.project}
                    >
                      {graph?.rootSessionId ?? selection.sessionId}
                    </span>
                  </span>
                  {graph && graph.sessions.length > 0 && (
                    <>
                      <Badge variant="secondary" className="gap-1 font-normal tabular-nums">
                        <Users className="size-3" aria-hidden />
                        {t("claudeWorkflow.sessions", { count: graph.sessions.length })}
                      </Badge>
                      <Badge variant="secondary" className="gap-1 font-normal tabular-nums">
                        <Copy className="size-3" aria-hidden />
                        {t("claudeWorkflow.copies", {
                          count: graph.sessions.length - 1,
                        })}
                      </Badge>
                    </>
                  )}
                  {graph && (
                    <span
                      className="text-muted-foreground ml-auto hidden max-w-full min-w-0 truncate font-mono text-xs @[40rem]:block"
                      title={t("claudeWorkflow.store", { path: graph.store })}
                    >
                      {graph.store}
                    </span>
                  )}
                </div>

                {error ? (
                  <div
                    role="alert"
                    className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 overflow-y-auto p-4 text-center"
                  >
                    <AlertTriangle className="size-6 shrink-0" aria-hidden />
                    <p className="text-foreground max-w-md text-sm break-words">{error}</p>
                    <p className="text-foreground max-w-md text-xs">
                      {t("claudeWorkflow.loadFailed")}
                    </p>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setReloadToken((value) => value + 1)}
                    >
                      <RefreshCw className="size-4" aria-hidden />
                      {t("claudeWorkflow.retry")}
                    </Button>
                  </div>
                ) : loading || graph === null ? (
                  <div
                    className="flex min-h-0 flex-1 items-stretch overflow-y-auto p-4"
                    aria-busy="true"
                  >
                    <Skeleton className="h-full min-h-40 w-full shrink-0 rounded-xl" />
                  </div>
                ) : layout ? (
                  <WorkflowCanvas
                    layout={layout}
                    selectedId={selectedId}
                    onSelect={(node: WorkflowNode | null) => setSelectedId(node?.id ?? null)}
                    onOpenSession={(node) => openSession(node.owner)}
                  />
                ) : null}
              </>
            )}
          </section>

          {detailInline && selected && (
            <aside className="border-border bg-card flex w-80 shrink-0 flex-col overflow-hidden rounded-xl border shadow-sm">
              <DetailPanel
                node={selected}
                sheet={false}
                onClose={closeDetail}
                onOpenSession={openSession}
              />
            </aside>
          )}
        </div>
      </section>

      {!detailInline && (
        <Sheet
          open={detailOpen}
          onOpenChange={(open) => {
            if (!open) closeDetail();
          }}
        >
          <SheetContent
            side="right"
            className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-sm"
            onCloseAutoFocus={(event) => {
              const id = pendingFocusRef.current;
              pendingFocusRef.current = null;
              if (!id) return;
              event.preventDefault();
              focusNode(id);
            }}
          >
            {selected && (
              <DetailPanel
                node={selected}
                sheet
                onClose={closeDetail}
                onOpenSession={openSession}
              />
            )}
          </SheetContent>
        </Sheet>
      )}
    </AppShell>
  );

  if (navInline) return page;

  return (
    <Sheet open={navOpen} onOpenChange={setNavOpen}>
      {page}
      <SheetContent side="left" className="w-full gap-2 sm:max-w-sm">
        <SheetHeader>
          <SheetTitle>{t("claudeWorkflow.familiesTitle")}</SheetTitle>
          <SheetDescription className="truncate font-mono text-xs" title={store}>
            {store}
          </SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-auto">{rail}</div>
      </SheetContent>
    </Sheet>
  );
}

/** The selected turn's full text and where to read it, in the side panel or a
 *  Sheet on a narrow board. */
function DetailPanel({
  node,
  sheet,
  onClose,
  onOpenSession,
}: {
  node: WorkflowNode;
  sheet: boolean;
  onClose: () => void;
  onOpenSession: (session: ClaudeWorkflowSession) => void;
}) {
  const { t } = useAppTranslation();
  const time = node.timestamp ? formatHistoryTime(Date.parse(node.timestamp)) : "";

  return (
    <>
      {sheet ? (
        <SheetHeader className="border-border flex shrink-0 flex-row items-center gap-2 space-y-0 border-b px-3 py-2 pr-10">
          <SheetTitle className="text-sm font-medium">{t("claudeWorkflow.detailTitle")}</SheetTitle>
          {time && (
            <span className="text-muted-foreground font-mono text-xs tabular-nums">{time}</span>
          )}
          <SheetDescription className="sr-only">{t("claudeWorkflow.detailTitle")}</SheetDescription>
        </SheetHeader>
      ) : (
        <div className="border-border flex h-10 shrink-0 items-center gap-2 border-b px-3">
          <span className="text-sm font-medium">{t("claudeWorkflow.detailTitle")}</span>
          {time && (
            <span className="text-muted-foreground font-mono text-xs tabular-nums">{time}</span>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="ml-auto size-7"
            title={t("claudeWorkflow.closeDetail")}
            aria-label={t("claudeWorkflow.closeDetail")}
            onClick={onClose}
          >
            <X className="size-3.5" aria-hidden />
          </Button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => onOpenSession(node.owner)}
        >
          <History className="size-4" aria-hidden />
          {t("claudeWorkflow.openSession")}
        </Button>
        <div>
          <p className="text-muted-foreground mb-1 text-xs font-medium">
            {t("claudeWorkflow.you")}
          </p>
          <p className="text-xs leading-relaxed break-words whitespace-pre-wrap">
            {node.empty
              ? t("claudeWorkflow.emptyFork")
              : node.question || t("claudeWorkflow.noQuestion")}
          </p>
        </div>
        <div>
          <p className="text-muted-foreground mb-1 text-xs font-medium">
            {t("claudeWorkflow.claude")}
          </p>
          <p className="text-muted-foreground text-xs leading-relaxed break-words whitespace-pre-wrap">
            {node.empty
              ? t("claudeWorkflow.emptyForkHint")
              : node.answer || t("claudeWorkflow.noReply")}
          </p>
        </div>

        <SessionList
          label={t("claudeWorkflow.inSessions", {
            count: node.sessions.length,
          })}
          sessions={node.sessions}
          onOpen={onOpenSession}
        />

        {node.branchOf.length > 0 && (
          <SessionList
            label={t("claudeWorkflow.continuedBy")}
            sessions={node.branchOf}
            onOpen={onOpenSession}
          />
        )}

        {node.branches.length > 0 && (
          <SessionList
            label={t("claudeWorkflow.branchedHere")}
            sessions={node.branches}
            onOpen={onOpenSession}
          />
        )}
      </div>
    </>
  );
}

/** The conversations a turn appears in, or the ones forked off it, each opening
 *  in the history viewer — where the messages themselves are read. */
function SessionList({
  label,
  sessions,
  onOpen,
}: {
  label: string;
  sessions: ClaudeWorkflowSession[];
  onOpen: (session: ClaudeWorkflowSession) => void;
}) {
  const { t } = useAppTranslation();
  const shown = sessions.slice(0, PANEL_LIST_MAX);
  return (
    <div>
      <p className="text-muted-foreground mb-1 text-xs font-medium">{label}</p>
      <div className="flex flex-col gap-1">
        {shown.map((session) => (
          <button
            key={`${session.project}-${session.sessionId}`}
            type="button"
            onClick={() => onOpen(session)}
            title={session.sessionId}
            className="border-border hover:bg-accent hover:text-accent-foreground focus-visible:outline-foreground flex items-center gap-1.5 rounded-lg border px-2 py-1 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-1"
          >
            <History className="text-muted-foreground size-3 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 truncate" title={session.title}>
              {session.title}
            </span>
            {session.forkUuid && (
              <GitFork className="text-muted-foreground size-3 shrink-0" aria-hidden />
            )}
          </button>
        ))}
        {sessions.length > shown.length && (
          <span className="text-muted-foreground px-1 text-xs tabular-nums">
            {t("claudeWorkflow.andMore", { count: sessions.length - shown.length })}
          </span>
        )}
      </div>
    </div>
  );
}
