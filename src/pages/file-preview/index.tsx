import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FolderTree } from "lucide-react";
import { toast } from "sonner";
import type { RemoteEntry } from "@/commands";
import { AppShell } from "@/components/app-shell";
import { absolutePath } from "@/components/file-preview/absolute-path";
import { FileTree } from "@/components/file-preview/file-tree";
import { PreviewHost, type PreviewTarget } from "@/components/space-preview/host";
import { ProjectPicker } from "@/components/project-picker";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

/**
 * Preview the files of one project, chosen at the top of the page.
 *
 * The tree is the same one the project editor reads — `project_tree`, one level
 * at a time — and the selected file is handed to `PreviewHost`, the same host
 * the project and notes tabs and the standalone preview window render. The host
 * owns the engine, the edit mode, the save and its encoding, so a file shows
 * the same way wherever it is opened.
 *
 * The tree spells its paths `/`-rooted; the backend wants an absolute Windows
 * path, so the two are joined here before the host sees them.
 */
export default function FilePreviewPage() {
  const { t } = useAppTranslation();
  const [root, setRoot] = useState("");
  const [selection, setSelection] = useState<{ path: string; name: string } | null>(null);
  const [narrow, setNarrow] = useState(false);
  const [narrowPane, setNarrowPane] = useState<"tree" | "detail">("tree");
  const [focusRequest, setFocusRequest] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  // The host cannot veto a target change, so the last dirty value is kept here
  // and the page asks before switching files or projects.
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);

  const target = useMemo<PreviewTarget | null>(
    () => (selection ? { path: absolutePath(root, selection.path), name: selection.name } : null),
    [root, selection]
  );

  const confirmDiscard = useCallback(() => {
    if (savingRef.current) return false;
    if (!dirtyRef.current) return true;
    return window.confirm(
      t("spacePreview.editor.discardConfirm", { defaultValue: "Discard the unsaved changes?" })
    );
  }, [t]);

  const onTreeError = useCallback(
    (message: string) => toast.error(t("filePreview.treeFailed"), { description: message }),
    [t]
  );

  // Switch between tree and detail from the available width of the split area,
  // not the window width: the app shell can take a large share of it.
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const update = (width: number) => setNarrow(width > 0 && width < 640);
    update(element.clientWidth);
    const observer = new ResizeObserver(([entry]) => update(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);

  const showTree = !narrow || !selection || narrowPane === "tree";
  const showDetail = !narrow || (selection !== null && narrowPane === "detail");

  return (
    <AppShell>
      <section className="flex h-full w-full flex-col gap-4">
        <ProjectPicker
          value={root}
          onChange={(next) => {
            if (!confirmDiscard()) return;
            setSelection(null);
            setNarrowPane("tree");
            setRoot(next);
          }}
        />
        {root ? (
          <div
            ref={containerRef}
            className="border-border bg-card relative flex min-h-0 flex-1 overflow-hidden rounded-lg border"
          >
            <aside
              aria-hidden={!showTree || undefined}
              inert={!showTree}
              className={cn(
                "bg-card flex min-h-0 flex-col overflow-hidden",
                narrow ? "absolute inset-0" : "border-border w-72 shrink-0 border-r",
                !showTree && "pointer-events-none invisible"
              )}
            >
              <div className="border-border flex h-10 shrink-0 items-center gap-2 border-b px-3">
                <FolderTree className="text-muted-foreground size-4" />
                <span className="text-sm font-medium">{t("filePreview.treeTitle")}</span>
              </div>
              <div className="min-h-0 flex-1 overflow-auto p-1">
                {/* Keyed on the root: the tree's loaded folders belong to the
                    project it was built for, not to the one now selected. */}
                <FileTree
                  key={root}
                  selectedPath={selection?.path ?? null}
                  focusRequest={focusRequest}
                  onSelectFile={(entry: RemoteEntry) => {
                    if (!confirmDiscard()) return;
                    setSelection({ path: entry.path, name: entry.name });
                    setNarrowPane("detail");
                  }}
                  onError={onTreeError}
                  labels={{
                    loading: t("filePreview.treeLoading"),
                    empty: t("filePreview.treeEmpty"),
                    failed: t("filePreview.treeFailed"),
                    retry: t("filePreview.treeRetry"),
                  }}
                />
              </div>
            </aside>

            <section
              aria-hidden={!showDetail || undefined}
              inert={!showDetail}
              className={cn(
                "bg-card flex min-w-0 flex-1 flex-col overflow-hidden",
                narrow && "absolute inset-0",
                !showDetail && "pointer-events-none invisible"
              )}
            >
              <PreviewHost
                mode="embedded"
                target={target}
                leadingAction={
                  narrow && selection
                    ? {
                        label: t("filePreview.backToTree"),
                        onClick: () => {
                          setNarrowPane("tree");
                          setFocusRequest((value) => value + 1);
                        },
                      }
                    : undefined
                }
                onDirtyChange={(dirty) => {
                  dirtyRef.current = dirty;
                }}
                onSavingChange={(saving) => {
                  savingRef.current = saving;
                }}
                className="min-h-0 flex-1"
              />
            </section>
          </div>
        ) : null}
      </section>
    </AppShell>
  );
}
