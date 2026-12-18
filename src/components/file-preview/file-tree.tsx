import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, FileIcon, Folder, FolderOpen, Loader2 } from "lucide-react";
import { projectTree, type RemoteEntry } from "@/commands";
import { formatBytes } from "@/lib/preview/lib/format";
import { cn } from "@/lib/utils";

/**
 * A read-only tree of the git-svn working copy.
 *
 * The working copy can hold `.git`, `node_modules` and build output, so it is
 * never read up front: each directory level is fetched when it is first
 * expanded, through the same `project_tree` command the project editor uses.
 * `.git` is filtered out by the backend, so nothing here has to know about it.
 *
 * This is deliberately not the codelet tree the notes and project pages mount.
 * Those are editors; this page only ever reads, and a plain recursive list is
 * all "pick a file to preview" needs.
 */
type FileTreeProps = {
  /** `/`-rooted path of the file currently open, or null. */
  selectedPath: string | null;
  onSelectFile: (entry: RemoteEntry) => void;
  /** Reported once when a directory below the root cannot be read. */
  onError: (message: string) => void;
  labels: { loading: string; empty: string; failed: string; retry: string };
  /** Bump to move focus back to the selected row, e.g. after returning from the preview. */
  focusRequest?: number;
};

export function FileTree({
  selectedPath,
  onSelectFile,
  onError,
  labels,
  focusRequest = 0,
}: FileTreeProps) {
  const [root, setRoot] = useState<RemoteEntry | null>(null);
  const [childrenByPath, setChildrenByPath] = useState<Record<string, RemoteEntry[]>>({});
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [loading, setLoading] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState(false);
  const [failedMessage, setFailedMessage] = useState("");
  const [rootLoading, setRootLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [compact, setCompact] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const focusedRequest = useRef(0);

  // The callbacks are usually inline arrows; keeping them in refs means the
  // initial load runs once instead of on every parent render.
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const onSelectRef = useRef(onSelectFile);
  onSelectRef.current = onSelectFile;

  useEffect(() => {
    let cancelled = false;
    setRoot(null);
    setChildrenByPath({});
    setExpanded(new Set());
    setFailed(false);
    setFailedMessage("");
    setRootLoading(true);
    projectTree("/", { depth: 1 })
      .then((result) => {
        if (cancelled) return;
        setRoot(result.entry);
        setChildrenByPath({ "/": result.entry.children ?? [] });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setFailed(true);
        setFailedMessage(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (!cancelled) setRootLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  useEffect(() => {
    const element = listRef.current;
    if (!element) return;
    const update = (width: number) => setCompact(width > 0 && width < 260);
    update(element.clientWidth);
    const observer = new ResizeObserver(([entry]) => update(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [root, failed]);

  useEffect(() => {
    if (!focusRequest || focusRequest === focusedRequest.current) return;
    focusedRequest.current = focusRequest;
    if (!selectedPath) return;
    const frame = requestAnimationFrame(() => {
      const row = rowRefs.current.get(selectedPath);
      if (!row) return;
      row.focus();
      row.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest, selectedPath, childrenByPath, expanded]);

  const loadChildren = useCallback(async (path: string) => {
    setLoading((previous) => new Set(previous).add(path));
    try {
      const result = await projectTree(path, { depth: 1 });
      setChildrenByPath((previous) => ({ ...previous, [path]: result.entry.children ?? [] }));
    } catch (error) {
      onErrorRef.current(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading((previous) => {
        const next = new Set(previous);
        next.delete(path);
        return next;
      });
    }
  }, []);

  const toggleDirectory = useCallback(
    (path: string) => {
      setExpanded((previous) => {
        const next = new Set(previous);
        if (next.has(path)) {
          next.delete(path);
        } else {
          next.add(path);
        }
        return next;
      });
      setChildrenByPath((previous) => {
        if (previous[path]) return previous;
        void loadChildren(path);
        return previous;
      });
    },
    [loadChildren]
  );

  if (failed) {
    return (
      <div role="alert" className="flex flex-col items-start gap-2 p-3">
        <p className="text-foreground text-xs">{labels.failed}</p>
        {failedMessage && (
          <p className="text-muted-foreground text-xs break-words whitespace-pre-wrap">
            {failedMessage}
          </p>
        )}
        <button
          type="button"
          disabled={rootLoading}
          onClick={() => {
            setRootLoading(true);
            setAttempt((value) => value + 1);
          }}
          className="border-border text-foreground hover:bg-accent focus-visible:outline-foreground self-start rounded-md border px-2 py-1 text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 disabled:opacity-50"
        >
          {labels.retry}
        </button>
      </div>
    );
  }

  if (!root) {
    return (
      <p role="status" className="text-muted-foreground flex items-center gap-2 p-3 text-xs">
        <Loader2 className="size-3.5 animate-spin" />
        {labels.loading}
      </p>
    );
  }

  const entries = childrenByPath["/"] ?? [];
  if (entries.length === 0) {
    return <p className="text-muted-foreground p-3 text-xs">{labels.empty}</p>;
  }

  const renderEntries = (items: RemoteEntry[], depth: number) =>
    items.map((entry) => {
      const isDirectory = entry.type === "directory";
      const isExpanded = expanded.has(entry.path);
      const isSelected = entry.path === selectedPath;
      const isLoading = loading.has(entry.path);

      return (
        <div key={entry.path}>
          <button
            ref={(node) => {
              if (node) rowRefs.current.set(entry.path, node);
              else rowRefs.current.delete(entry.path);
            }}
            type="button"
            aria-expanded={isDirectory ? isExpanded : undefined}
            aria-busy={isDirectory && isLoading ? true : undefined}
            aria-current={!isDirectory && isSelected ? "true" : undefined}
            aria-description={entry.path}
            onClick={() => (isDirectory ? toggleDirectory(entry.path) : onSelectRef.current(entry))}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            className={cn(
              "hover:bg-accent focus-visible:outline-foreground relative flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-[13px] focus-visible:outline-2 focus-visible:-outline-offset-2",
              isSelected &&
                "bg-accent before:bg-foreground font-medium before:absolute before:inset-y-1 before:left-1 before:w-0.5 before:rounded-full"
            )}
            title={entry.path}
          >
            {isDirectory ? (
              <>
                <ChevronRight
                  className={cn(
                    "text-muted-foreground size-3.5 shrink-0 transition-transform",
                    isExpanded && "rotate-90"
                  )}
                />
                {isExpanded ? (
                  <FolderOpen className="text-muted-foreground size-3.5 shrink-0" />
                ) : (
                  <Folder className="text-muted-foreground size-3.5 shrink-0" />
                )}
              </>
            ) : (
              <>
                <span className="size-3.5 shrink-0" />
                <FileIcon className="text-muted-foreground size-3.5 shrink-0" />
              </>
            )}
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
            {isLoading ? (
              <Loader2 className="text-muted-foreground size-3 shrink-0 animate-spin" />
            ) : (
              !compact &&
              entry.size !== undefined && (
                <span className="text-muted-foreground shrink-0 text-right text-xs tabular-nums">
                  {formatBytes(entry.size)}
                </span>
              )
            )}
          </button>
          {isDirectory &&
            isExpanded &&
            childrenByPath[entry.path] &&
            renderEntries(childrenByPath[entry.path] ?? [], depth + 1)}
        </div>
      );
    });

  return (
    <div ref={listRef} className="py-1">
      {renderEntries(entries, 0)}
    </div>
  );
}
