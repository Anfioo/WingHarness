import { useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Code2,
  Braces,
  Download,
  FilePlus2,
  Folder,
  FolderPlus,
  FolderTree,
  Pencil,
  Plus,
  Search,
  SearchX,
  Terminal,
  Trash2,
  Upload,
} from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { EmptyPane } from "@/components/api-client/empty-pane";
import { FileTree, type FileTreeItemMeta } from "@/components/api-client/file-tree";
import { MethodBadge } from "@/components/api-client/method-badge";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Input } from "@/components/ui/input";
import { AllFormatImportDialog } from "@/features/api-client/import/all-format-dialog";
import { SchemaPane } from "@/features/api-client/schemas/schema-pane";
import { findRequestInTree, useApiClient } from "@/features/api-client/store";
import { buildCurlCommandFromRequest } from "@/lib/api-core/kivo/adapter";
import { createEmptyRequest } from "@/lib/api-core/request-model";
import { cn } from "@/lib/utils";
import { ConfirmDeleteDialog, NodeNameDialog } from "./dialogs";
import { buildTreeEntries, collectNodeIds, entryChildren, type TreeEntry } from "./tree";
import { useExpandedNodes } from "./use-expanded";

/** The in-progress name prompt: creating under `parentId`, or renaming `id`. */
type NameDialogState =
  | { mode: "create"; parentId: string; value: string }
  | { mode: "rename"; id: string; value: string; original: string }
  | null;

/** The row awaiting delete confirmation, so the copy can name what is removed. */
type DeleteTarget = { id: string; name: string; kind: "node" | "request" } | null;

/** What the tree context menu asks the host to export. */
export type CollectionExportTarget = string | { scope: "request"; requestId: string };

export interface CollectionPaneProps {
  /** F2 export dialog hook; undefined when no coordinator has mounted it. */
  onExport?: (target: CollectionExportTarget) => void;
  /** F2 codegen dialog hook; undefined when no coordinator has mounted it. */
  onGenerateCode?: (requestId?: string) => void;
}

/**
 * The collection tree: the left column of the workspace. It renders the open
 * workspace's `collections` as an expandable tree of folders and requests,
 * filters it by name, and offers create/rename/delete through a row context
 * menu. All mutations go through the store; this pane only wires the UI to it.
 */
export function CollectionPane({ onExport, onGenerateCode }: CollectionPaneProps = {}) {
  const { t } = useTranslation("translation", { keyPrefix: "apiClient.collection" });
  const { t: tCommon } = useTranslation("translation", { keyPrefix: "apiClient.common" });
  const { t: tTransfer } = useTranslation("translation", { keyPrefix: "apiClient.transfer" });
  const { t: tSchemas } = useTranslation("translation", { keyPrefix: "apiClient.schemas" });

  const tree = useApiClient((state) => state.tree);
  const selectedRequestId = useApiClient((state) => state.selectedRequestId);
  const draft = useApiClient((state) => state.draft);
  const selectRequest = useApiClient((state) => state.selectRequest);
  const selectSchemaTab = useApiClient((state) => state.selectSchemaTab);
  const addRequest = useApiClient((state) => state.addRequest);
  const addFolder = useApiClient((state) => state.addFolder);
  const renameNode = useApiClient((state) => state.renameNode);
  const deleteNode = useApiClient((state) => state.deleteNode);
  const deleteRequest = useApiClient((state) => state.deleteRequest);

  const [query, setQuery] = useState("");
  const [nameDialog, setNameDialog] = useState<NameDialogState>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importTargetId, setImportTargetId] = useState<string | undefined>(undefined);
  const [sidebarView, setSidebarView] = useState<"collections" | "schemas">("collections");

  const collections = tree?.collections ?? null;
  const topLevelIds = useMemo(() => (collections ?? []).map((node) => node.id), [collections]);
  const { expanded, toggle, expand } = useExpandedNodes(tree?.id ?? "", topLevelIds);

  const filtering = query.trim() !== "";
  const entries = useMemo(() => buildTreeEntries(collections ?? [], query), [collections, query]);
  // While filtering, reveal every surviving branch so matches are visible.
  const expandedForRender = useMemo(
    () => (filtering ? new Set(collectNodeIds(entries)) : expanded),
    [filtering, entries, expanded]
  );

  const openCreateDialog = (parentId: string, value: string) =>
    setNameDialog({ mode: "create", parentId, value });

  // Selecting a request returns the main area to the fixed Request tab, so a
  // model tab never hides the request the user just picked.
  const openRequest = (id: string) => {
    selectRequest(id);
    selectSchemaTab(null);
  };

  const openCollectionDialog = () => openCreateDialog("", t("defaults.collection"));

  const createRequest = (parentId: string) => {
    const request = createEmptyRequest(t("defaults.request"));
    addRequest(parentId, request);
    expand(parentId);
    openRequest(request.id);
  };

  const submitName = () => {
    const dialog = nameDialog;
    const name = dialog?.value.trim() ?? "";
    if (!dialog || name === "") return;
    if (dialog.mode === "create") {
      const id = addFolder(dialog.parentId, name);
      if (dialog.parentId !== "") expand(dialog.parentId);
      else expand(id);
    } else {
      renameNode(dialog.id, name);
    }
    setNameDialog(null);
  };

  const confirmDelete = () => {
    const target = deleteTarget;
    if (!target) return;
    if (target.kind === "node") deleteNode(target.id);
    else deleteRequest(target.id);
    setDeleteTarget(null);
    toast.success(t("toast.deleted", { name: target.name }));
  };

  const openImportDialog = (targetId?: string) => {
    setImportTargetId(targetId);
    setImportOpen(true);
  };

  const copyAsCurl = async (requestId: string) => {
    const saved = tree ? findRequestInTree(tree, requestId) : null;
    const request = draft && draft.id === requestId ? draft : saved;
    if (!request) return;
    const command = buildCurlCommandFromRequest(request);
    try {
      await navigator.clipboard.writeText(command);
      toast.success(tTransfer("curl.copySuccess"));
    } catch (error) {
      console.error("Failed to copy cURL command:", error);
      toast.error(tCommon("actions.error"));
    }
  };

  const renderRow = (entry: TreeEntry, meta: FileTreeItemMeta): ReactNode => {
    const node = entry.kind === "node" ? entry.node : null;
    const request = entry.kind === "request" ? entry.request : null;
    const selected = request !== null && entry.id === selectedRequestId;
    const Chevron = meta.expanded ? ChevronDown : ChevronRight;

    return (
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            data-selected={selected || undefined}
            onClick={() => (node ? meta.toggle() : openRequest(entry.id))}
            style={{ paddingLeft: 6 + meta.depth * 12 }}
            className={cn(
              "relative flex h-7 min-w-0 cursor-default items-center gap-1.5 rounded pr-2 text-xs",
              selected ? "bg-accent text-accent-foreground" : "hover:bg-accent/50"
            )}
          >
            {selected ? (
              <span
                aria-hidden
                className="bg-primary absolute top-1/2 left-0 h-4 w-0.5 -translate-y-1/2 rounded-full"
              />
            ) : null}
            {meta.hasChildren ? (
              <span
                aria-hidden
                className="text-muted-foreground -ml-0.5 flex size-4 shrink-0 items-center justify-center rounded"
              >
                <Chevron className="size-3.5" />
              </span>
            ) : (
              <span aria-hidden className="size-4 shrink-0" />
            )}
            {node ? (
              <Folder className="text-muted-foreground size-3.5 shrink-0" />
            ) : (
              <MethodBadge method={request?.method ?? "GET"} />
            )}
            <span className="truncate" title={entry.name}>
              {entry.name}
            </span>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent
          className="w-44"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            document.getElementById(`api-tree-item-${entry.id}`)?.focus();
          }}
        >
          {node ? (
            <>
              <ContextMenuItem onSelect={() => createRequest(entry.id)}>
                <FilePlus2 className="size-3.5" />
                {t("menu.newRequest")}
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => openCreateDialog(entry.id, t("defaults.folder"))}>
                <FolderPlus className="size-3.5" />
                {t("menu.newFolder")}
              </ContextMenuItem>
              <ContextMenuSeparator />
            </>
          ) : null}
          <ContextMenuItem
            onSelect={() =>
              setNameDialog({
                mode: "rename",
                id: entry.id,
                value: entry.name,
                original: entry.name,
              })
            }
          >
            <Pencil className="size-3.5" />
            {tCommon("actions.rename")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => openImportDialog(entry.id)}>
            <Upload className="size-3.5" />
            {tTransfer("import.title")}
          </ContextMenuItem>
          <ContextMenuItem
            disabled={!onExport}
            onSelect={() =>
              onExport?.(
                entry.kind === "request" ? { scope: "request", requestId: entry.id } : entry.id
              )
            }
          >
            <Download className="size-3.5" />
            {tTransfer("export.title")}
          </ContextMenuItem>
          <ContextMenuItem
            disabled={!onGenerateCode}
            onSelect={() => onGenerateCode?.(entry.kind === "request" ? entry.id : undefined)}
          >
            <Code2 className="size-3.5" />
            {tTransfer("codegen.title")}
          </ContextMenuItem>
          <ContextMenuItem
            disabled={entry.kind !== "request" || !request}
            onSelect={() => void copyAsCurl(entry.id)}
          >
            <Terminal className="size-3.5" />
            {tTransfer("curl.copy")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            variant="destructive"
            onSelect={() => setDeleteTarget({ id: entry.id, name: entry.name, kind: entry.kind })}
          >
            <Trash2 className="size-3.5" />
            {tCommon("actions.delete")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    );
  };

  const hasCollections = (collections?.length ?? 0) > 0;

  let body: ReactNode;
  if (tree === null) {
    body = (
      <EmptyPane
        icon={<FolderTree className="size-5" />}
        title={t("empty.noWorkspace.title")}
        description={t("empty.noWorkspace.description")}
      />
    );
  } else if (!hasCollections) {
    body = (
      <EmptyPane
        icon={<FolderTree className="size-5" />}
        title={t("empty.noCollections.title")}
        description={t("empty.noCollections.description")}
        action={
          <Button variant="secondary" size="sm" onClick={openCollectionDialog}>
            <FolderPlus className="size-3.5" />
            {t("newCollection")}
          </Button>
        }
      />
    );
  } else if (filtering && entries.length === 0) {
    body = (
      <EmptyPane
        icon={<SearchX className="size-5" />}
        title={t("empty.noMatch.title")}
        description={t("empty.noMatch.description", { query: query.trim() })}
      />
    );
  } else {
    body = (
      <FileTree
        items={entries}
        getKey={(entry) => entry.id}
        getChildren={entryChildren}
        expanded={expandedForRender}
        onToggle={toggle}
        onActivate={(entry) => {
          if (entry.kind === "node") toggle(entry.id);
          else openRequest(entry.id);
        }}
        selectedKey={selectedRequestId}
        renderItem={renderRow}
        idPrefix="api-tree-item"
        className="py-1"
        aria-label={t("title")}
      />
    );
  }

  const dialogTitle =
    nameDialog?.mode === "rename"
      ? t("nameDialog.renameTitle")
      : nameDialog?.mode === "create" && nameDialog.parentId === ""
        ? t("nameDialog.newCollectionTitle")
        : t("nameDialog.newFolderTitle");
  const dialogDescription =
    nameDialog?.mode === "rename"
      ? t("nameDialog.renameDescription", { name: nameDialog.original })
      : t("nameDialog.newDescription");
  const deleteDescription =
    deleteTarget?.kind === "node"
      ? t("delete.nodeDescription", { name: deleteTarget.name })
      : t("delete.requestDescription", { name: deleteTarget?.name ?? "" });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-border flex h-9 shrink-0 items-center gap-1 border-b px-2">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-pressed={sidebarView === "collections"}
          onClick={() => setSidebarView("collections")}
          className={cn("gap-1.5 px-2 text-xs", sidebarView === "collections" && "bg-accent")}
        >
          <FolderTree className="size-3.5" />
          <span className="truncate">{t("title")}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-pressed={sidebarView === "schemas"}
          onClick={() => setSidebarView("schemas")}
          className={cn("gap-1.5 px-2 text-xs", sidebarView === "schemas" && "bg-accent")}
        >
          <Braces className="size-3.5" />
          <span className="truncate">{tSchemas("title")}</span>
        </Button>
        {sidebarView === "collections" ? (
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={openCollectionDialog}
              disabled={tree === null}
              aria-label={t("newCollection")}
            >
              <Plus className="size-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => openImportDialog()}
              disabled={tree === null}
              aria-label={tTransfer("import.collectionOrCurl")}
            >
              <Upload className="size-3.5" />
            </Button>
          </div>
        ) : null}
      </div>

      {sidebarView === "collections" ? (
        <>
          <div className="border-border shrink-0 border-b px-3 py-2">
            <div className="relative">
              <Search className="text-faint pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("searchPlaceholder")}
                aria-label={t("searchLabel")}
                className="h-7 pl-8 text-xs"
              />
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">{body}</div>
        </>
      ) : (
        <SchemaPane embedded />
      )}

      <NodeNameDialog
        open={nameDialog !== null}
        value={nameDialog?.value ?? ""}
        title={dialogTitle}
        description={dialogDescription}
        onChange={(value) =>
          setNameDialog((current) => (current ? { ...current, value } : current))
        }
        onCancel={() => setNameDialog(null)}
        onSubmit={submitName}
      />

      <ConfirmDeleteDialog
        open={deleteTarget !== null}
        title={t("delete.title")}
        description={deleteDescription}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />

      <AllFormatImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        workspaceId={tree?.id ?? null}
        targetCollectionId={importTargetId}
        onImported={() => {
          void useApiClient.getState().openWorkspace(tree?.id ?? "");
        }}
      />
    </div>
  );
}

export default CollectionPane;
