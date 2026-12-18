/**
 * Claude Code's stored conversations, read only.
 *
 * The left rail lists the projects Claude Code has sessions for; picking one
 * loads its transcript on the right, either as nodes — one per message, tool
 * calls folded away — or as the full transcript the chat page shows.
 *
 * Nothing here talks to the model. What it can do is copy: clone a whole
 * session, or fork it at the reply the CLI had been waiting on, which is the
 * node view's "one node becomes two".
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  Copy,
  Download,
  FolderOpen,
  GitFork,
  History,
  MoreHorizontal,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import {
  listClaudeProjects,
  loadClaudeProjectSession,
  saveTextFile,
  type ClaudeLoadedSession,
  type ClaudeNewSession,
  type ClaudeProjectSummary,
  type ClaudeSessionBranch,
} from "@/commands";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/overlays";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useRouter } from "@/lib/router";
import { toTranscriptItems } from "@/lib/use-claude/history-items";
import { TranscriptPane } from "../claude-chat/transcript-pane";
import { useElementWidth } from "../claude-chat/use-width";
import { exportFileName, sessionMarkdown, type ExportMode } from "./markdown";
import { HistoryNavigator, type HistorySelection } from "./navigator";
import { NewSessionDialog, type CopyRequest } from "./new-session-dialog";
import { NodeFlow } from "./node-flow";
import { toNodes, type ConversationNode } from "./nodes";

type ViewMode = "nodes" | "full";

/** Below this the project rail moves into a Sheet and the header wraps. */
const NARROW_WIDTH = 860;

/**
 * The session a link pointed at. The workflow canvas opens a conversation here
 * with `?project=&session=&title=`, so that clicking a node on the board lands
 * on that conversation in the viewer.
 */
function selectionFromSearch(search: string): HistorySelection | null {
  const params = new URLSearchParams(search);
  const project = params.get("project");
  const sessionId = params.get("session");
  if (!project || !sessionId) return null;
  return { project, sessionId, title: params.get("title") || sessionId };
}

export default function ClaudeHistoryPage() {
  const { t } = useAppTranslation();
  const { search, navigate } = useRouter();
  const [projects, setProjects] = useState<ClaudeProjectSummary[] | null>(null);
  const [root, setRoot] = useState("");
  const [listError, setListError] = useState("");
  const [selection, setSelection] = useState<HistorySelection | null>(() =>
    selectionFromSearch(search)
  );
  const [loaded, setLoaded] = useState<{
    project: string;
    sessionId: string;
    data: ClaudeLoadedSession;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [view, setView] = useState<ViewMode>("nodes");
  // Bumped after a copy, so the rail and the viewer re-read what changed.
  const [token, setToken] = useState(0);
  const [copy, setCopy] = useState<CopyRequest | null>(null);
  const [exporting, setExporting] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [layoutRef, width] = useElementWidth<HTMLDivElement>();
  const narrow = width > 0 && width < NARROW_WIDTH;
  const copyReturnFocusRef = useRef<HTMLElement | null>(null);
  const moreTriggerRef = useRef<HTMLButtonElement | null>(null);
  const selectionRef = useRef<HistorySelection | null>(selection);

  useEffect(() => {
    selectionRef.current = selection;
  }, [selection]);

  useEffect(() => {
    let cancelled = false;
    setListError("");
    listClaudeProjects()
      .then((view) => {
        if (cancelled) return;
        setProjects(view.projects);
        setRoot(view.root);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setProjects([]);
        setListError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    if (!selection) {
      setLoaded(null);
      setError("");
      setLoading(false);
      return;
    }
    let cancelled = false;
    const requestProject = selection.project;
    const requestSessionId = selection.sessionId;
    setLoading(true);
    setError("");
    loadClaudeProjectSession(requestProject, requestSessionId)
      .then((data) => {
        if (!cancelled) {
          setLoaded({ project: requestProject, sessionId: requestSessionId, data });
        }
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
  }, [selection, token, loadAttempt]);

  // Every action that reads the transcript is gated on this one derived value:
  // it must be the exact project and session selected now, and not reloading.
  const session =
    selection &&
    loaded &&
    loaded.project === selection.project &&
    loaded.sessionId === selection.sessionId &&
    !loading
      ? loaded.data
      : null;
  const sessionReady = session !== null;
  const busyLoading = loading || (selection !== null && session === null && error === "");

  const nodes = useMemo(() => (session ? toNodes(session.records) : []), [session]);
  const items = useMemo(() => (session ? toTranscriptItems(session.records) : []), [session]);
  // Copies of the whole session are not tied to a node, so the header lists them.
  const clones = (session?.branches ?? []).filter((branch) => !branch.forkUuid);

  const openBranch = useCallback((branch: ClaudeSessionBranch) => {
    setSelection({ project: branch.project, sessionId: branch.sessionId, title: branch.title });
  }, []);

  // The workflow page draws one conversation together with everything copied or
  // forked out of it, so a session is handed over by its project and id.
  const openFamily = useCallback(
    (target: HistorySelection) => {
      const params = new URLSearchParams({
        project: target.project,
        session: target.sessionId,
        title: target.title,
      });
      navigate(`/claude-workflow?${params.toString()}`);
    },
    [navigate]
  );

  const openCopyDialog = useCallback((request: CopyRequest) => {
    copyReturnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCopy(request);
  }, []);

  const closeCopy = useCallback(() => {
    setCopy(null);
    const target = copyReturnFocusRef.current;
    copyReturnFocusRef.current = null;
    requestAnimationFrame(() => {
      if (target?.isConnected) target.focus();
      else moreTriggerRef.current?.focus();
    });
  }, []);

  const handleCreated = useCallback((created: ClaudeNewSession, title: string) => {
    copyReturnFocusRef.current = null;
    setCopy(null);
    setToken((value) => value + 1);
    setSelection({ project: created.project, sessionId: created.sessionId, title });
  }, []);

  // The dialog comes first: a cancelled save must not build a file nobody asked
  // for, and the picked path is what lets the backend write outside its roots.
  const handleExport = useCallback(
    async (mode: ExportMode) => {
      // A selection change keeps the previous session on screen until the new
      // one loads; exporting then would pair its title with the old records.
      if (!session || !selection || busyLoading) return;
      const requestProject = selection.project;
      const requestSessionId = selection.sessionId;
      const requestTitle = selection.title;
      const records = session.records;
      const path = await save({
        defaultPath: exportFileName(requestTitle, requestSessionId),
        filters: [{ name: "Markdown", extensions: ["md"] }],
      });
      if (!path) return;
      // The selection may have changed while the system dialog was open.
      const current = selectionRef.current;
      if (
        !current ||
        current.project !== requestProject ||
        current.sessionId !== requestSessionId
      ) {
        return;
      }
      setExporting(true);
      try {
        await saveTextFile(
          path,
          sessionMarkdown({
            title: requestTitle,
            project: requestProject,
            sessionId: requestSessionId,
            records,
            mode,
            t,
          })
        );
        toast.success(t("claudeHistory.exportDone"));
      } catch (err: unknown) {
        toast.error(`${t("claudeHistory.exportFailed")}: ${String(err)}`);
      } finally {
        setExporting(false);
      }
    },
    [session, selection, busyLoading, t]
  );

  const handleSelect = useCallback((next: HistorySelection) => {
    setSelection(next);
    setNavOpen(false);
  }, []);

  const navigator = (
    <HistoryNavigator
      projects={projects}
      root={root}
      loading={projects === null}
      error={listError}
      reloadToken={token}
      selection={selection}
      onSelect={narrow ? handleSelect : setSelection}
    />
  );

  const projectsTrigger = narrow ? (
    <SheetTrigger asChild>
      <Button variant="outline" size="sm" className="shrink-0">
        <FolderOpen className="size-4" aria-hidden />
        {t("claudeHistory.projectsTitle")}
      </Button>
    </SheetTrigger>
  ) : null;

  const renderBody = (content: React.ReactNode) => {
    if (!selection) return null;
    if (error) {
      return (
        <div
          role="alert"
          className="flex min-h-0 flex-1 flex-col items-start gap-2 overflow-y-auto p-4"
        >
          <p className="text-foreground flex items-start gap-2 text-sm">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 break-words">
              {t("claudeHistory.sessionLoadFailed", { title: selection.title })}
            </span>
          </p>
          <p className="text-foreground text-xs break-words">{error}</p>
          <Button variant="outline" size="sm" onClick={() => setLoadAttempt((value) => value + 1)}>
            <RefreshCw className="size-4" aria-hidden />
            {t("claudeHistory.retry")}
          </Button>
        </div>
      );
    }
    if (busyLoading || session === null) {
      return (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4" aria-busy="true">
          {[0, 1, 2].map((row) => (
            <Skeleton key={row} className="h-20 w-full shrink-0 rounded-xl" />
          ))}
        </div>
      );
    }
    if (session.records.length === 0) {
      return (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <p className="text-muted-foreground text-sm">{t("claudeHistory.sessionEmpty")}</p>
        </div>
      );
    }
    return content;
  };

  const page = (
    <AppShell>
      <section className="flex h-full w-full flex-col gap-4">
        <div ref={layoutRef} className="flex min-h-0 flex-1 gap-4">
          {!narrow && (
            <aside className="border-border bg-card flex w-72 shrink-0 flex-col overflow-hidden rounded-xl border shadow-sm">
              <div className="border-border flex h-10 shrink-0 items-center gap-2 border-b px-3">
                <History className="text-muted-foreground size-4" aria-hidden />
                <span className="text-sm font-medium">{t("claudeHistory.projectsTitle")}</span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="ml-auto"
                  title={t("claudeHistory.refresh")}
                  aria-label={t("claudeHistory.refresh")}
                  onClick={() => setToken((value) => value + 1)}
                >
                  <RefreshCw className="size-3.5" aria-hidden />
                </Button>
              </div>
              <div className="min-h-0 flex-1 overflow-auto">{navigator}</div>
            </aside>
          )}

          <section className="border-border bg-card flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border shadow-sm">
            {selection === null ? (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                <History className="text-muted-foreground size-10" aria-hidden />
                <p className="text-muted-foreground text-sm">{t("claudeHistory.empty")}</p>
                {projectsTrigger}
              </div>
            ) : (
              <Tabs
                value={view}
                onValueChange={(value) => setView(value as ViewMode)}
                className="flex min-h-0 flex-1 flex-col gap-0"
              >
                <div className="border-border flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
                  {projectsTrigger}
                  <div className="min-w-0 flex-1 basis-56">
                    <span
                      tabIndex={0}
                      title={selection.title}
                      className="focus-visible:outline-foreground block truncate rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2"
                    >
                      {selection.title}
                    </span>
                    <span
                      className="text-muted-foreground block truncate font-mono text-xs"
                      title={selection.sessionId}
                    >
                      {selection.sessionId}
                    </span>
                  </div>

                  <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
                    <TabsList className="page-tabs h-8">
                      <TabsTrigger value="nodes">{t("claudeHistory.viewNodes")}</TabsTrigger>
                      <TabsTrigger value="full">{t("claudeHistory.viewFull")}</TabsTrigger>
                    </TabsList>
                    {clones.length > 0 && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="outline" size="sm">
                            <Copy className="size-4" aria-hidden />
                            {t("claudeHistory.copiesCount", { count: clones.length })}
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="max-w-72">
                          {clones.map((branch) => (
                            <DropdownMenuItem
                              key={branch.sessionId}
                              title={branch.title}
                              onSelect={() => openBranch(branch)}
                            >
                              <Copy className="size-3.5 shrink-0" aria-hidden />
                              <span className="min-w-0 truncate">{branch.title}</span>
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          ref={moreTriggerRef}
                          variant="outline"
                          size="icon-sm"
                          aria-label={t("claudeHistory.moreActions")}
                          title={t("claudeHistory.moreActions")}
                        >
                          <MoreHorizontal className="size-4" aria-hidden />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => openFamily(selection)}>
                          <GitFork className="size-4" aria-hidden />
                          {t("claudeHistory.viewFamily")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={!sessionReady}
                          onSelect={() =>
                            openCopyDialog({
                              kind: "clone",
                              defaultTitle: `${selection.title} ${t("claudeHistory.copySuffix")}`,
                            })
                          }
                        >
                          <Copy className="size-4" aria-hidden />
                          {t("claudeHistory.clone")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="outline" size="sm" disabled={!sessionReady || exporting}>
                          <Download className="size-4" aria-hidden />
                          {t("claudeHistory.export")}
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => void handleExport("conversation")}>
                          {t("claudeHistory.exportConversation")}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => void handleExport("tools")}>
                          {t("claudeHistory.exportWithTools")}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => void handleExport("full")}>
                          {t("claudeHistory.exportFull")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>

                <TabsContent value="nodes" className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  {renderBody(
                    <div className="min-h-0 flex-1 overflow-y-auto p-4">
                      <NodeFlow
                        nodes={nodes}
                        branches={session?.branches ?? []}
                        onFork={(node: ConversationNode) =>
                          openCopyDialog({
                            kind: "fork",
                            forkUuid: node.uuid,
                            defaultTitle: `${selection.title} ${t("claudeHistory.branchSuffix")}`,
                          })
                        }
                        onOpenBranch={openBranch}
                      />
                    </div>
                  )}
                </TabsContent>
                <TabsContent value="full" className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  {renderBody(<TranscriptPane items={items} embedded live={false} />)}
                </TabsContent>
              </Tabs>
            )}
          </section>
        </div>
      </section>

      {copy && selection && (
        <NewSessionDialog
          key={`${copy.kind}-${copy.forkUuid ?? "all"}`}
          request={copy}
          project={selection.project}
          sessionId={selection.sessionId}
          onClose={closeCopy}
          onCreated={handleCreated}
        />
      )}
    </AppShell>
  );

  if (!narrow) return page;

  return (
    <Sheet open={navOpen} onOpenChange={setNavOpen}>
      {page}
      <SheetContent side="left" className="w-full gap-2 sm:max-w-sm">
        <SheetHeader>
          <SheetTitle>{t("claudeHistory.projectsTitle")}</SheetTitle>
          <SheetDescription className="truncate font-mono text-xs" title={root}>
            {root}
          </SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-auto">{navigator}</div>
      </SheetContent>
    </Sheet>
  );
}
