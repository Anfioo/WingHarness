/**
 * The left rail: the projects that have a conversation family, each expanding to
 * the families themselves.
 *
 * A family is named after the conversation everything was copied from, so this
 * is the list of the conversations a picture can be opened for — a fork or a
 * clone is never an entry of its own, it is part of the family it came out of.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Copy, FolderGit2, GitFork } from "lucide-react";
import type { ClaudeFamilySummary } from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { formatHistoryTime } from "../claude-chat/format";

export interface FamilySelection {
  project: string;
  sessionId: string;
  title: string;
}

export function FamilyRail({
  families,
  store,
  loading,
  error,
  activeKey,
  onSelect,
}: {
  families: ClaudeFamilySummary[] | null;
  store: string;
  loading: boolean;
  error: string;
  /** The family on the board, derived from the loaded graph's root. */
  activeKey: { project: string; sessionId: string } | null;
  onSelect: (selection: FamilySelection) => void;
}) {
  const { t } = useAppTranslation();
  const [expanded, setExpanded] = useState<string | null>(null);
  const activeKeyText = activeKey ? `${activeKey.project}\u0000${activeKey.sessionId}` : null;
  const lastAutoKeyRef = useRef<string | null>(null);

  // The page can be opened on a family — or on one of its copies — so the
  // project the loaded graph belongs to opens once when the family changes;
  // folding it by hand afterwards is left alone.
  useEffect(() => {
    if (!activeKey || !activeKeyText) return;
    if (lastAutoKeyRef.current === activeKeyText) return;
    lastAutoKeyRef.current = activeKeyText;
    setExpanded(activeKey.project);
  }, [activeKey, activeKeyText]);

  const groups = useMemo(() => {
    const byProject = new Map<string, ClaudeFamilySummary[]>();
    for (const family of families ?? []) {
      const list = byProject.get(family.rootProject);
      if (list) list.push(family);
      else byProject.set(family.rootProject, [family]);
    }
    return [...byProject.entries()];
  }, [families]);

  if (loading) {
    return (
      <div className="flex flex-col gap-2 p-3">
        {[0, 1, 2, 3].map((row) => (
          <Skeleton key={row} className="h-10 w-full rounded-lg" />
        ))}
      </div>
    );
  }

  if (families === null || families.length === 0) {
    return (
      <p className={cn("p-3 text-sm", error ? "text-foreground" : "text-muted-foreground")}>
        {error || t("claudeWorkflow.familiesEmpty")}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-1 p-2">
      <p className="text-muted-foreground truncate px-2 py-1 font-mono text-xs" title={store}>
        {store}
      </p>
      {groups.map(([project, rows]) => {
        const open = expanded === project;
        return (
          <div key={project}>
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setExpanded(open ? null : project)}
              title={project}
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
                  {projectName(project)}
                </span>
                <span
                  className={cn(
                    "block truncate font-mono text-xs",
                    open
                      ? "text-accent-foreground"
                      : "text-muted-foreground group-hover:text-accent-foreground"
                  )}
                >
                  {project}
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
                {rows.length}
              </span>
            </button>

            {open && (
              <div className="border-border mt-1 ml-4 flex flex-col gap-1 border-l pl-2">
                {rows.map((family) => {
                  const active =
                    activeKey?.project === family.rootProject &&
                    activeKey.sessionId === family.rootSessionId;
                  return (
                    <button
                      key={family.rootSessionId}
                      type="button"
                      aria-current={active ? "true" : undefined}
                      title={family.rootSessionId}
                      onClick={() =>
                        onSelect({
                          project: family.rootProject,
                          sessionId: family.rootSessionId,
                          title: family.title,
                        })
                      }
                      className={cn(
                        "group text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-foreground flex flex-col gap-1 rounded-lg px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2",
                        active && "bg-accent text-accent-foreground"
                      )}
                    >
                      <span className="flex items-start gap-2">
                        <span
                          className={cn(
                            "line-clamp-2 min-w-0 flex-1 text-sm",
                            active && "font-medium"
                          )}
                        >
                          {family.title}
                        </span>
                        <span
                          className="flex size-4 shrink-0 items-center justify-center"
                          aria-hidden
                        >
                          {active && <Check className="size-3.5" />}
                        </span>
                      </span>
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn(
                            "font-mono text-xs tabular-nums",
                            active
                              ? "text-accent-foreground"
                              : "text-muted-foreground group-hover:text-accent-foreground"
                          )}
                        >
                          {formatHistoryTime(family.lastMs || family.modifiedMs)}
                        </span>
                        {family.forks > 0 && (
                          <Badge
                            variant="secondary"
                            className="gap-1 px-1.5 py-0 text-[10px] tabular-nums"
                          >
                            <GitFork className="size-2.5" aria-hidden />
                            {family.forks}
                          </Badge>
                        )}
                        {family.clones > 0 && (
                          <Badge
                            variant="secondary"
                            className="gap-1 px-1.5 py-0 text-[10px] tabular-nums"
                          >
                            <Copy className="size-2.5" aria-hidden />
                            {family.clones}
                          </Badge>
                        )}
                      </span>
                    </button>
                  );
                })}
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
