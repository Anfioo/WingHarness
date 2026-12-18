import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, Folder } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/features/git/diff/diff-ui";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

interface TreeFolder<T> {
  name: string;
  path: string;
  folders: TreeFolder<T>[];
  files: T[];
  count: number;
}

function buildFileTree<T>(items: T[], pathOf: (item: T) => string): TreeFolder<T> {
  interface Node<T> {
    name: string;
    path: string;
    folders: Map<string, Node<T>>;
    files: T[];
  }
  const root: Node<T> = { name: "", path: "", folders: new Map(), files: [] };
  for (const item of items) {
    const parts = pathOf(item).split("/");
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const name = parts[i];
      const path = parts.slice(0, i + 1).join("/");
      let child = node.folders.get(name);
      if (!child) {
        child = { name, path, folders: new Map(), files: [] };
        node.folders.set(name, child);
      }
      node = child;
    }
    node.files.push(item);
  }
  const finalize = (node: Node<T>): TreeFolder<T> => {
    let name = node.name;
    let current = node;
    while (name !== "" && current.folders.size === 1 && current.files.length === 0) {
      const only = [...current.folders.values()][0];
      name = `${name}/${only.name}`;
      current = only;
    }
    const folders = [...current.folders.values()]
      .map(finalize)
      .sort((a, b) => a.name.localeCompare(b.name));
    const files = [...current.files].sort((a, b) => pathOf(a).localeCompare(pathOf(b)));
    const count = files.length + folders.reduce((sum, f) => sum + f.count, 0);
    return { name: name || "", path: current.path || "", folders, files, count };
  };
  return finalize(root);
}

function TreeLevel<T>({
  folder,
  depth,
  collapsed,
  onToggle,
  renderFile,
}: {
  folder: TreeFolder<T>;
  depth: number;
  collapsed: Set<string>;
  onToggle: (path: string) => void;
  renderFile: (item: T, depth: number) => React.ReactNode;
}) {
  return (
    <div>
      {folder.folders.map((child) => (
        <div key={child.path}>
          <button
            type="button"
            onClick={() => onToggle(child.path)}
            className="text-muted-foreground hover:bg-muted flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-xs"
            style={{ paddingLeft: 8 + depth * 14 }}
          >
            <ChevronRight
              className={cn(
                "size-3 shrink-0 transition-transform",
                !collapsed.has(child.path) && "rotate-90"
              )}
            />
            <Folder className="size-3 shrink-0" />
            <span className="min-w-0 flex-1 truncate text-left font-medium">{child.name}</span>
            <span className="text-muted-foreground text-[10px]">{child.count}</span>
          </button>
          {!collapsed.has(child.path) && (
            <TreeLevel
              folder={child}
              depth={depth + 1}
              collapsed={collapsed}
              onToggle={onToggle}
              renderFile={renderFile}
            />
          )}
        </div>
      ))}
      {folder.files.map((item) => renderFile(item, depth))}
    </div>
  );
}

function folderPaths<T>(folder: TreeFolder<T>, into: string[] = []): string[] {
  for (const child of folder.folders) {
    into.push(child.path);
    folderPaths(child, into);
  }
  return into;
}

export interface FileTreeFold {
  epoch: number;
  mode: "collapse" | "expand";
}

export interface FileTreeFoldState {
  hasFolders: boolean;
  allCollapsed: boolean;
}

export const INITIAL_FOLD: FileTreeFold = { epoch: 0, mode: "expand" };

export function nextFold(fold: FileTreeFold, mode: FileTreeFold["mode"]): FileTreeFold {
  return { epoch: fold.epoch + 1, mode };
}

export function FileTreeFoldButton({
  state,
  onFold,
}: {
  state: FileTreeFoldState | null;
  onFold: (mode: FileTreeFold["mode"]) => void;
}) {
  const { t } = useAppTranslation();
  if (!state?.hasFolders) return null;
  const label = state.allCollapsed
    ? t("gitRepo.diff.files.expandAllFolders")
    : t("gitRepo.diff.files.collapseAllFolders");
  return (
    <Hint label={label}>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={label}
        onClick={() => onFold(state.allCollapsed ? "expand" : "collapse")}
      >
        {state.allCollapsed ? (
          <ChevronsUpDown className="size-3.5" />
        ) : (
          <ChevronsDownUp className="size-3.5" />
        )}
      </Button>
    </Hint>
  );
}

export function treeIndent(depth: number): number {
  return 8 + depth * 14 + 14;
}

function collectVisible<T>(folder: TreeFolder<T>, collapsed: Set<string>, out: T[]): void {
  for (const child of folder.folders) {
    if (collapsed.has(child.path)) continue;
    collectVisible(child, collapsed, out);
  }
  for (const file of folder.files) out.push(file);
}

export function FileTree<T>({
  items,
  pathOf,
  renderFile,
  fold,
  onFoldState,
  onVisibleChange,
  defaultCollapsed,
}: {
  items: T[];
  pathOf: (item: T) => string;
  renderFile: (item: T, depth: number) => React.ReactNode;
  fold?: FileTreeFold;
  onFoldState?: (state: FileTreeFoldState) => void;
  onVisibleChange?: (visible: T[]) => void;
  defaultCollapsed?: (folderPath: string) => boolean;
}) {
  const root = useMemo(() => buildFileTree(items, pathOf), [items, pathOf]);
  const paths = useMemo(() => folderPaths(root), [root]);
  const [collapsed, setCollapsed] = useState<Set<string>>(
    () => new Set(defaultCollapsed ? paths.filter((p) => defaultCollapsed(p)) : [])
  );

  useEffect(() => {
    if (!fold || fold.epoch === 0) return;
    setCollapsed(fold.mode === "collapse" ? new Set(paths) : new Set());
  }, [fold, paths]);

  const report = useRef(onFoldState);
  const reportVisible = useRef(onVisibleChange);
  const visible = useMemo(() => {
    const out: T[] = [];
    collectVisible(root, collapsed, out);
    return out;
  }, [root, collapsed]);

  useEffect(() => {
    report.current = onFoldState;
    reportVisible.current = onVisibleChange;
  }, [onFoldState, onVisibleChange]);

  useEffect(() => {
    reportVisible.current?.(visible);
  }, [visible]);

  useEffect(() => {
    report.current?.({
      hasFolders: paths.length > 0,
      allCollapsed: paths.length > 0 && paths.every((p) => collapsed.has(p)),
    });
  }, [paths, collapsed]);

  useEffect(
    () => () => {
      report.current?.({ hasFolders: false, allCollapsed: false });
    },
    []
  );

  const onToggle = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  return (
    <TreeLevel
      folder={root}
      depth={0}
      collapsed={collapsed}
      onToggle={onToggle}
      renderFile={renderFile}
    />
  );
}
