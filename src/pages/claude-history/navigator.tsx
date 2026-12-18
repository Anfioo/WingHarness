/**
 * The left rail: every project Claude Code has stored sessions for, each
 * expanding to its sessions.
 *
 * A project's sessions are read only when it is expanded, so opening the page
 * costs one directory scan rather than one per project. Sessions this app copied
 * carry a badge saying what they were copied from.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  FolderGit2,
  Loader2,
  RotateCw,
  TriangleAlert,
} from "lucide-react";
import {
  listClaudeProjectSessions,
  type ClaudeProjectSummary,
  type ClaudeSessionSummary,
} from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { formatHistoryTime } from "../claude-chat/format";

export interface HistorySelection {
  project: string;
  sessionId: string;
  title: string;
}

interface ProjectSessionsState {
  rows?: ClaudeSessionSummary[];
  loading: boolean;
  error?: string;
}

export function HistoryNavigator({
  projects,
  root,
  selection,
  loading,
  error,
  /** Bumped after a copy, to re-read the session lists. */
  reloadToken,
  onSelect,
}: {
  projects: ClaudeProjectSummary[] | null;
  root: string;
  selection: HistorySelection | null;
  loading: boolean;
  error: string;
  reloadToken: number;
  onSelect: (selection: HistorySelection) => void;
}) {
  const { t } = useAppTranslation();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [states, setStates] = useState<Record<string, ProjectSessionsState>>({});
  // Which project is open, readable from the reload effect without making it a
  // dependency — re-reading after a copy must not close the open project.
  const expandedRef = useRef<string | null>(null);
  // One request generation per project, so a slow answer for a project the
  // user already moved away from cannot overwrite newer state.
  const requestSeq = useRef<Record<string, number>>({});
  const lastSelectionKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const seqs = requestSeq.current;
    return () => {
      for (const key of Object.keys(seqs)) seqs[key] += 1;
    };
  }, []);

  const load = useCallback((project: string) => {
    const seq = (requestSeq.current[project] ?? 0) + 1;
    requestSeq.current[project] = seq;
    setStates((current) => ({
      ...current,
      [project]: { ...current[project], loading: true, error: undefined },
    }));
    listClaudeProjectSessions(project)
      .then((view) => {
        if (requestSeq.current[project] !== seq) return;
        setStates((current) => ({
          ...current,
          [project]: { rows: view.sessions, loading: false, error: undefined },
        }));
      })
      .catch((err: unknown) => {
        if (requestSeq.current[project] !== seq) return;
        const message = err instanceof Error ? err.message : String(err);
        setStates((current) => ({
          ...current,
          // Keep whatever rows were already on screen; an error is not an empty
          // list.
          [project]: { ...current[project], loading: false, error: message },
        }));
      });
  }, []);

  // A copy changes what a project holds, so the lists read earlier are stale.
  useEffect(() => {
    for (const key of Object.keys(requestSeq.current)) requestSeq.current[key] += 1;
    setStates({});
    const project = expandedRef.current;
    if (project) load(project);
  }, [reloadToken, load]);

  // A session can be selected from outside — the workflow canvas links to one —
  // so the rail opens the project holding it instead of leaving it collapsed.
  // Only an actual selection change does this; expanding another project by hand
  // must not snap back when that project's rows arrive.
  useEffect(() => {
    if (!selection) {
      lastSelectionKeyRef.current = null;
      return;
    }
    const key = `${selection.project}\u0000${selection.sessionId}`;
    if (lastSelectionKeyRef.current === key) return;
    lastSelectionKeyRef.current = key;
    const project = selection.project;
    expandedRef.current = project;
    setExpanded(project);
    const entry = states[project];
    if (!entry || (entry.rows === undefined && !entry.loading)) load(project);
  }, [selection, states, load]);

  const toggle = useCallback(
    (project: string) => {
      const next = expandedRef.current === project ? null : project;
      expandedRef.current = next;
      setExpanded(next);
      if (next) {
        const entry = states[project];
        if (!entry || (entry.rows === undefined && !entry.loading)) load(project);
      }
    },
    [load, states]
  );

  if (loading) {
    return (
      <div className="flex flex-col gap-2 p-3">
        {[0, 1, 2, 3].map((row) => (
          <Skeleton key={row} className="h-10 w-full rounded-lg" />
        ))}
      </div>
    );
  }

  if (projects === null || projects.length === 0) {
    return (
      <p className="text-foreground p-3 text-sm break-words">
        {error || t("claudeHistory.projectsEmpty")}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-1 p-2">
      <p className="text-muted-foreground truncate px-2 py-1 font-mono text-xs" title={root}>
        {root}
      </p>
      {projects.map((project) => {
        const open = expanded === project.slug;
        const entry = states[project.slug];
        const rows = entry?.rows;
        const showLoading =
          open && (entry?.loading === true || (rows === undefined && entry?.error === undefined));
        const showError = open && entry?.error !== undefined;
        return (
          <div key={project.slug}>
            <button
              type="button"
              aria-expanded={open}
              onClick={() => toggle(project.slug)}
              title={project.path}
              className={cn(
                "group text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-foreground flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2",
                open && "bg-accent/60 text-accent-foreground"
              )}
            >
              {open ? (
                <ChevronDown className="text-muted-foreground size-4 shrink-0" aria-hidden />
              ) : (
                <ChevronRight className="text-muted-foreground size-4 shrink-0" aria-hidden />
              )}
              <FolderGit2 className="text-muted-foreground size-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className={cn("block truncate text-sm", open && "font-medium")}>
                  {projectName(project.path)}
                </span>
                <span
                  className={cn(
                    "block truncate font-mono text-xs",
                    open
                      ? "text-accent-foreground"
                      : "text-muted-foreground group-hover:text-accent-foreground"
                  )}
                >
                  {project.path}
                </span>
              </span>
              <span
                className={cn(
                  "shrink-0 text-xs tabular-nums",
                  open
                    ? "text-accent-foreground"
                    : "text-muted-foreground group-hover:text-accent-foreground"
                )}
              >
                {project.sessionCount}
              </span>
            </button>

            {open && (
              <div className="border-border mt-1 ml-4 flex flex-col gap-1 border-l pl-2">
                {showLoading && rows === undefined ? (
                  <span className="text-muted-foreground inline-flex items-center gap-2 px-2 py-1.5 text-xs">
                    <Loader2 className="size-3.5 animate-spin" aria-hidden />
                    {t("claudeHistory.sessionsLoading")}
                  </span>
                ) : (
                  <>
                    {showError && (
                      <div role="alert" className="flex flex-col gap-1 px-2 py-1.5">
                        <span className="text-foreground flex items-start gap-1.5 text-xs">
                          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                          <span className="min-w-0 flex-1">
                            {t("claudeHistory.sessionsLoadFailed")}
                          </span>
                        </span>
                        {entry?.error && (
                          <span className="text-foreground text-xs break-words">{entry.error}</span>
                        )}
                        <Button
                          variant="ghost"
                          size="xs"
                          className="self-start"
                          onClick={() => load(project.slug)}
                        >
                          <RotateCw className="size-3" aria-hidden />
                          {t("claudeHistory.retry")}
                        </Button>
                      </div>
                    )}
                    {showLoading && rows !== undefined && (
                      <span className="text-muted-foreground inline-flex items-center gap-2 px-2 py-1.5 text-xs">
                        <Loader2 className="size-3.5 animate-spin" aria-hidden />
                        {t("claudeHistory.sessionsLoading")}
                      </span>
                    )}
                    {rows !== undefined && rows.length === 0 && !showError && !showLoading ? (
                      <span className="text-muted-foreground px-2 py-1.5 text-xs">
                        {t("claudeHistory.sessionsEmpty")}
                      </span>
                    ) : (
                      rows?.map((session) => {
                        const selected =
                          selection?.sessionId === session.id && selection.project === project.slug;
                        return (
                          <button
                            key={session.id}
                            type="button"
                            aria-current={selected ? "true" : undefined}
                            title={session.preview || session.title}
                            onClick={() =>
                              onSelect({
                                project: project.slug,
                                sessionId: session.id,
                                title: session.title,
                              })
                            }
                            className={cn(
                              "group text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-foreground flex flex-col gap-1 rounded-lg px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2",
                              selected && "bg-accent text-accent-foreground"
                            )}
                          >
                            <span className="flex items-start gap-2">
                              <span
                                className={cn(
                                  "line-clamp-2 min-w-0 flex-1 text-sm",
                                  selected && "font-medium"
                                )}
                              >
                                {session.title}
                              </span>
                              <span
                                className="flex size-4 shrink-0 items-center justify-center"
                                aria-hidden
                              >
                                {selected && <Check className="size-3.5" />}
                              </span>
                            </span>
                            <span className="flex flex-wrap items-center gap-2">
                              <span
                                className={cn(
                                  "font-mono text-xs tabular-nums",
                                  selected
                                    ? "text-accent-foreground"
                                    : "text-muted-foreground group-hover:text-accent-foreground"
                                )}
                              >
                                {formatHistoryTime(session.modifiedMs)}
                              </span>
                              {session.origin && (
                                <Badge
                                  variant="secondary"
                                  className="px-1.5 py-0 text-[10px] font-normal"
                                  title={t(`claudeHistory.origin_${session.origin.kind}`)}
                                >
                                  {t(`claudeHistory.origin_${session.origin.kind}`)}
                                </Badge>
                              )}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The last segment of a working directory, which is what names the project. */
function projectName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}
