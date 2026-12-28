import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open as pickDirectory } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  Clock,
  FolderGit2,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  MoreHorizontal,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { openProjectIconDialog } from "@/components/git/project-icon-dialog";
import { ProjectIconMenu } from "@/components/git/project-icon-menu";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  openWorkspaceTarget,
  pathsExist,
  projectForget,
  projectRecentList,
  projectRemember,
  type ProjectEntry,
} from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useProjectIcons } from "@/hooks/use-project-icons";
import type { ProjectIcon } from "@/lib/git-core";
import {
  openProjectWindow,
  openProjectWindowLabels,
  projectWindowLabel,
} from "@/lib/project-windows";
import { cn } from "@/lib/utils";

const EMPTY_RECENTS: ProjectEntry[] = [];

/** Epoch milliseconds as a locale-aware "3 hours ago". */
function relativeTime(ms: number, language: string): string {
  if (!Number.isFinite(ms)) return "";
  const deltaSeconds = Math.round((ms - Date.now()) / 1000);
  const abs = Math.abs(deltaSeconds);
  const format = new Intl.RelativeTimeFormat(language, { numeric: "auto" });
  if (abs < 60) return format.format(deltaSeconds, "second");
  if (abs < 3600) return format.format(Math.round(deltaSeconds / 60), "minute");
  if (abs < 86_400) return format.format(Math.round(deltaSeconds / 3600), "hour");
  if (abs < 86_400 * 30) return format.format(Math.round(deltaSeconds / 86_400), "day");
  if (abs < 86_400 * 365) return format.format(Math.round(deltaSeconds / (86_400 * 30)), "month");
  return format.format(Math.round(deltaSeconds / (86_400 * 365)), "year");
}

/**
 * The project picker: the app's start page. Picking a folder opens it in a
 * window of its own (`@/lib/project-windows`), so this route never shows a
 * project itself and carries no `?path=` — several projects can be open at
 * once, each in its own window.
 *
 * The recent list is the backend's (`projectRecentList`), not localStorage:
 * `projectRemember` records an open and this page re-reads it.
 */
export default function ProjectPage() {
  const { t, language } = useAppTranslation();

  const [query, setQuery] = useState("");
  // `null` until the first read answers; an empty array is a real, empty list.
  const [recents, setRecents] = useState<ProjectEntry[] | null>(null);
  const [recentsLoading, setRecentsLoading] = useState(true);
  const [recentsError, setRecentsError] = useState<string | null>(null);
  const recentsRequest = useRef(0);
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [openLabels, setOpenLabels] = useState<Set<string>>(new Set());

  const [pathInput, setPathInput] = useState("");
  const pathInputRef = useRef<HTMLInputElement>(null);
  const [openBusy, setOpenBusy] = useState(false);
  const busyRef = useRef(false);

  const loadRecents = useCallback(() => {
    const request = ++recentsRequest.current;
    setRecentsLoading(true);
    void projectRecentList()
      .then((list) => {
        if (request !== recentsRequest.current) return;
        setRecents(list);
        setRecentsError(null);
      })
      .catch((error: unknown) => {
        if (request !== recentsRequest.current) return;
        console.error("Failed to load recent projects:", error);
        setRecentsError(String(error));
      })
      .finally(() => {
        if (request === recentsRequest.current) setRecentsLoading(false);
      });
  }, []);

  // Which projects already have a window open, in the same identity the window
  // labels use. Nothing announces a window closing, so the list is re-scanned
  // whenever this window comes back to the front — the only moment it can change
  // without this page doing it.
  const refreshOpenLabels = useCallback(() => {
    void openProjectWindowLabels().then((labels) => setOpenLabels(new Set(labels)));
  }, []);

  useEffect(() => {
    loadRecents();
    refreshOpenLabels();
    const refresh = () => {
      refreshOpenLabels();
      loadRecents();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [loadRecents, refreshOpenLabels]);

  const recentList = recents ?? EMPTY_RECENTS;
  const iconPaths = useMemo(() => recentList.map((project) => project.path), [recentList]);
  const icons = useProjectIcons(iconPaths);

  // A recent whose folder has since been deleted cannot be opened.
  useEffect(() => {
    if (recentList.length === 0) {
      setMissing(new Set());
      return;
    }
    let cancelled = false;
    void pathsExist(recentList.map((project) => project.path))
      .then((flags) => {
        if (cancelled) return;
        const next = new Set<string>();
        recentList.forEach((project, index) => {
          if (!flags[index]) next.add(project.path);
        });
        setMissing(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [recentList]);

  const rememberAndOpen = useCallback(
    async (path: string) => {
      await projectRemember(path);
      await openProjectWindow(path);
      loadRecents();
      refreshOpenLabels();
    },
    [loadRecents, refreshOpenLabels]
  );

  const reportOpenError = useCallback(
    (error: unknown) => {
      toast.error(t("projectHome.toast.openFailed"), { description: String(error) });
      console.error("Failed to open the project:", error);
    },
    [t]
  );

  const openProject = useCallback(
    async (rawPath: string) => {
      const path = rawPath.trim();
      if (!path || busyRef.current) return;
      if (missing.has(path)) {
        toast.error(t("projectHome.toast.missingFolder"));
        return;
      }
      busyRef.current = true;
      setOpenBusy(true);
      try {
        await rememberAndOpen(path);
      } catch (error) {
        reportOpenError(error);
      } finally {
        busyRef.current = false;
        setOpenBusy(false);
      }
    },
    [missing, rememberAndOpen, reportOpenError, t]
  );

  const browseIntoInput = useCallback(async (trigger: HTMLButtonElement | null) => {
    const dir = await pickDirectory({ directory: true });
    if (typeof dir === "string") {
      setPathInput(dir);
      requestAnimationFrame(() => {
        const input = pathInputRef.current;
        if (!input) return;
        input.focus();
        input.scrollIntoView?.({ block: "nearest" });
      });
    } else {
      trigger?.focus();
    }
  }, []);

  const openTypedPath = useCallback(async () => {
    const path = pathInput.trim();
    if (!path || busyRef.current) return;
    busyRef.current = true;
    setOpenBusy(true);
    try {
      const [exists] = await pathsExist([path]);
      if (!exists) {
        toast.error(t("projectHome.toast.missingFolder"));
        return;
      }
      await rememberAndOpen(path);
    } catch (error) {
      reportOpenError(error);
    } finally {
      busyRef.current = false;
      setOpenBusy(false);
    }
  }, [pathInput, rememberAndOpen, reportOpenError, t]);

  const removeRecent = useCallback(
    async (path: string) => {
      try {
        await projectForget(path);
        loadRecents();
      } catch (error) {
        toast.error(t("projectHome.recent.removeFailed"), { description: String(error) });
        console.error("Failed to forget the project:", error);
      }
    },
    [loadRecents, t]
  );

  const revealPath = useCallback(
    async (path: string) => {
      try {
        await openWorkspaceTarget(path, "explorer");
      } catch (error) {
        toast.error(t("projectHome.recent.revealFailed"), { description: String(error) });
        console.error("Failed to reveal the project:", error);
      }
    },
    [t]
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return recentList;
    return recentList.filter(
      (project) =>
        project.path.toLowerCase().includes(needle) || project.name.toLowerCase().includes(needle)
    );
  }, [recentList, query]);

  const recentErrorBar = recentsError ? (
    <div
      role="alert"
      className="border-border flex flex-wrap items-center gap-2 border-b px-4 py-2 text-xs"
    >
      <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 truncate" title={recentsError}>
        {t("projectHome.recent.loadFailedReason", { reason: recentsError })}
      </span>
      <Button
        variant="outline"
        size="sm"
        className="shrink-0"
        onClick={loadRecents}
        disabled={recentsLoading}
      >
        <RefreshCw className={cn("size-3.5", recentsLoading && "animate-spin")} />
        {t("projectHome.recent.retry")}
      </Button>
    </div>
  ) : null;

  return (
    <div className="flex flex-1 flex-col overflow-y-auto">
      <div className="animate-fade-in w-full px-6 py-6">
        <header className="mb-6 flex items-center gap-3">
          <span className="bg-primary/10 text-primary flex size-12 shrink-0 items-center justify-center rounded-xl">
            <FolderGit2 className="size-6" />
          </span>
          <div className="min-w-0">
            <h1 className="text-primary text-xl font-semibold tracking-tight">
              {t("projectHome.header.title")}
            </h1>
            <p className="text-muted-foreground text-sm">{t("projectHome.header.tagline")}</p>
          </div>
        </header>

        <section className="animate-slide-up border-border bg-card shadow-soft @container rounded-lg border p-4">
          <div className="mb-3 flex items-center gap-3">
            <span className="bg-primary/15 text-primary flex size-9 shrink-0 items-center justify-center rounded-md">
              <FolderOpen className="size-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-medium">{t("projectHome.open.title")}</h2>
              <p className="text-muted-foreground text-xs">{t("projectHome.open.hint")}</p>
            </div>
          </div>
          <div className="flex flex-col gap-2 @md:flex-row @md:items-center">
            <Input
              ref={pathInputRef}
              value={pathInput}
              onChange={(event) => setPathInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void openTypedPath();
              }}
              placeholder={t("projectHome.open.pathPlaceholder")}
              aria-label={t("projectHome.open.pathLabel")}
              className="h-8 min-w-0 flex-1 text-sm"
            />
            <div className="flex shrink-0 gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={(event) => void browseIntoInput(event.currentTarget)}
              >
                {t("projectHome.open.browse")}
              </Button>
              <Button
                size="sm"
                onClick={() => void openTypedPath()}
                disabled={!pathInput.trim() || openBusy}
              >
                {openBusy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                {openBusy ? t("projectHome.open.opening") : t("projectHome.open.open")}
              </Button>
            </div>
          </div>
        </section>

        <section className="animate-slide-up border-border bg-card shadow-soft mt-3 rounded-lg border">
          <div className="border-border flex flex-wrap items-center gap-2 border-b px-4 py-3">
            <Clock className="text-muted-foreground size-4" />
            <h2 className="text-sm font-medium">{t("projectHome.recent.title")}</h2>
            {recents !== null ? (
              <span className="text-muted-foreground text-xs tabular-nums">{visible.length}</span>
            ) : null}
            <div className="relative ml-auto w-52 max-w-full">
              <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("projectHome.recent.searchPlaceholder")}
                aria-label={t("projectHome.recent.searchLabel")}
                className="h-7 pl-8 text-xs"
              />
            </div>
          </div>

          {recents === null && recentsLoading ? (
            <div className="p-3" role="status" aria-label={t("projectHome.recent.loading")}>
              <span className="sr-only">{t("projectHome.recent.loading")}</span>
              <div className="space-y-1" aria-hidden>
                {[0, 1, 2].map((index) => (
                  <div key={index} className="flex items-center gap-3 px-2 py-1.5">
                    <Skeleton className="size-8 shrink-0 rounded-md" />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <Skeleton className="h-3 w-1/3 rounded" />
                      <Skeleton className="h-2.5 w-2/3 rounded" />
                    </div>
                    <Skeleton className="h-3 w-16 rounded" />
                  </div>
                ))}
              </div>
            </div>
          ) : recents === null && recentsError ? (
            <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
              <span className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-full">
                <AlertTriangle className="size-6" aria-hidden />
              </span>
              <div>
                <p className="text-sm font-medium">{t("projectHome.recent.loadFailedTitle")}</p>
                <p className="text-muted-foreground mx-auto mt-1 max-w-md text-xs">
                  {t("projectHome.recent.loadFailedDescription")}
                </p>
              </div>
              <div className="border-border bg-muted/30 text-foreground mx-auto max-h-32 w-full max-w-md overflow-auto rounded-md border px-2 py-1.5 text-left font-mono text-xs leading-relaxed [overflow-wrap:anywhere] break-words whitespace-pre-wrap select-text">
                {recentsError}
              </div>
              <Button variant="outline" size="sm" onClick={loadRecents} disabled={recentsLoading}>
                <RefreshCw className={cn("size-3.5", recentsLoading && "animate-spin")} />
                {t("projectHome.recent.retry")}
              </Button>
            </div>
          ) : recents !== null && recents.length === 0 ? (
            <>
              {recentErrorBar}
              <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
                <span className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-full">
                  <FolderGit2 className="size-6" />
                </span>
                <div>
                  <p className="text-sm font-medium">{t("projectHome.recent.emptyTitle")}</p>
                  <p className="text-muted-foreground mx-auto mt-1 max-w-md text-xs">
                    {t("projectHome.recent.emptyDescription")}
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={(event) => void browseIntoInput(event.currentTarget)}
                >
                  {t("projectHome.open.browse")}
                </Button>
              </div>
            </>
          ) : (
            <>
              {recentErrorBar}
              {visible.length === 0 ? (
                <p className="text-muted-foreground px-4 py-8 text-center text-xs">
                  {t("projectHome.recent.noMatch", { query })}
                </p>
              ) : (
                <ul className="p-1">
                  {visible.map((project) => (
                    <RecentRow
                      key={project.path}
                      project={project}
                      icon={icons.get(project.path)}
                      openedAt={relativeTime(project.openedAt, language)}
                      isOpen={openLabels.has(projectWindowLabel(project.path))}
                      isMissing={missing.has(project.path)}
                      labels={{
                        alreadyOpen: t("projectHome.recent.alreadyOpen"),
                        missing: t("projectHome.recent.missing"),
                        menuAria: t("projectHome.recent.menuAria", { name: project.name }),
                        open: t("projectHome.recent.open"),
                        focus: t("projectHome.recent.focus"),
                        reveal: t("projectHome.recent.reveal"),
                        viewIcon: t("projectIcon.menu.view"),
                        remove: t("projectHome.recent.remove"),
                      }}
                      onOpen={() => void openProject(project.path)}
                      onReveal={() => void revealPath(project.path)}
                      onRemove={() => void removeRecent(project.path)}
                    />
                  ))}
                </ul>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}

interface RecentRowLabels {
  alreadyOpen: string;
  missing: string;
  menuAria: string;
  open: string;
  focus: string;
  reveal: string;
  viewIcon: string;
  remove: string;
}

function RecentRow({
  project,
  icon,
  openedAt,
  isOpen,
  isMissing,
  labels,
  onOpen,
  onReveal,
  onRemove,
}: {
  project: ProjectEntry;
  icon?: ProjectIcon;
  openedAt: string;
  isOpen: boolean;
  isMissing: boolean;
  labels: RecentRowLabels;
  onOpen: () => void;
  onReveal: () => void;
  onRemove: () => void;
}) {
  return (
    <li className="group hover:bg-accent focus-within:bg-accent flex items-center gap-3 rounded-md px-2 py-1.5">
      <button
        type="button"
        onClick={onOpen}
        disabled={isMissing}
        className="focus-visible:outline-foreground flex min-w-0 flex-1 items-center gap-3 rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid disabled:cursor-not-allowed"
      >
        <ProjectIconMenu
          path={project.path}
          name={project.name || project.path}
          icon={icon}
          missing={isMissing}
          className="size-8"
          textClassName="text-xs"
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="text-foreground group-hover:text-accent-foreground group-focus-within:text-accent-foreground truncate text-sm font-medium">
              {project.name || project.path}
            </span>
            {isOpen ? (
              <Badge variant="secondary" className="shrink-0 px-1.5 text-[10px]">
                {labels.alreadyOpen}
              </Badge>
            ) : null}
          </span>
          <span
            className="text-foreground group-hover:text-accent-foreground group-focus-within:text-accent-foreground block truncate font-mono text-xs"
            title={project.path}
          >
            {project.path}
          </span>
        </span>
      </button>

      <span className="text-muted-foreground group-hover:text-accent-foreground group-focus-within:text-accent-foreground w-24 shrink-0 text-right text-xs tabular-nums">
        {isMissing ? (
          <span className="text-foreground group-hover:text-accent-foreground group-focus-within:text-accent-foreground flex items-center justify-end gap-1">
            <AlertTriangle className="size-3 shrink-0" aria-hidden />
            {labels.missing}
          </span>
        ) : (
          openedAt
        )}
      </span>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
            aria-label={labels.menuAria}
          >
            <MoreHorizontal className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem onSelect={onOpen} disabled={isMissing}>
            <FolderGit2 className="size-3.5" />
            {isOpen ? labels.focus : labels.open}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onReveal} disabled={isMissing}>
            <FolderOpen className="size-3.5" />
            {labels.reveal}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => openProjectIconDialog(project.path, project.name || project.path)}
          >
            <ImageIcon className="size-3.5" />
            {labels.viewIcon}
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={onRemove}>
            <Trash2 className="size-3.5" />
            {labels.remove}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
