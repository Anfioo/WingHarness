import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertCircle, Loader2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";
import { Button } from "@/components/ui/button";
import { CollectionPane } from "@/features/api-client/collection";
import { CodegenDialog } from "@/features/api-client/codegen/dialog";
import { EnvironmentBar } from "@/features/api-client/environment/env-bar";
import { EnvironmentDialog } from "@/features/api-client/environment/dialog";
import { ExportDialog } from "@/features/api-client/export/dialog";
import { AllFormatImportDialog } from "@/features/api-client/import/all-format-dialog";
import { RequestPane } from "@/features/api-client/request";
import { ResponsePane } from "@/features/api-client/response";
import { findRequestInTree, useApiClient } from "@/features/api-client/store";
import { useApiClientSaveShortcut } from "@/features/api-client/use-save-shortcut";
import { showApiHome } from "@/lib/api-windows";
import type { ExportSource } from "@/lib/api-core/types";

const COLLECTION_DEFAULT_SIZE = 22;
const RESPONSE_DEFAULT_SIZE = 40;

/** Mount contract for the import / export / codegen dialogs added by W1–W2. */
export interface TransferDialogs {
  allFormatImportOpen: boolean;
  onAllFormatImportOpenChange: (open: boolean) => void;
  exportOpen: boolean;
  onExportOpenChange: (open: boolean) => void;
  exportSource: ExportSource;
  onExportSourceChange: (source: ExportSource) => void;
  codegenOpen: boolean;
  onCodegenOpenChange: (open: boolean) => void;
  codegenRequestId: string | null;
  onCodegenRequestIdChange: (requestId: string | null) => void;
}

/**
 * Shared dialog host for the import / export / codegen flows.
 */
export function TransferDialogHost({
  workspaceId,
  allFormatImportOpen,
  onAllFormatImportOpenChange,
  exportOpen,
  onExportOpenChange,
  exportSource,
  codegenOpen,
  onCodegenOpenChange,
  codegenRequestId,
}: TransferDialogs & { workspaceId: string }) {
  const open = useApiClient((state) => state.openWorkspace);
  const tree = useApiClient((state) => state.tree);
  const draft = useApiClient((state) => state.draft);
  const openDialog = useCallback(
    (next: boolean) => {
      onAllFormatImportOpenChange(next);
      if (!next) {
        // Import already reloaded the store; re-sync this window's revision.
        void open(workspaceId).catch(() => undefined);
      }
    },
    [onAllFormatImportOpenChange, open, workspaceId]
  );
  const codegenRequest = useMemo(() => {
    if (codegenRequestId && tree) return findRequestInTree(tree, codegenRequestId);
    return draft;
  }, [codegenRequestId, tree, draft]);
  return (
    <>
      <AllFormatImportDialog
        open={allFormatImportOpen}
        onOpenChange={openDialog}
        workspaceId={workspaceId}
        onImported={() => void open(workspaceId).catch(() => undefined)}
      />
      <ExportDialog
        open={exportOpen}
        onOpenChange={onExportOpenChange}
        workspaceId={workspaceId}
        source={exportSource}
      />
      <CodegenDialog
        open={codegenOpen}
        onOpenChange={onCodegenOpenChange}
        request={codegenRequest}
      />
    </>
  );
}

/**
 * One workspace: the collection tree on the left, the request editor in the
 * middle and the response viewer on the right. The panes are placeholders the
 * collection/request/response phases replace wholesale; the layout and the
 * window plumbing around them are what this phase ships.
 *
 * The layout is remembered per workspace (`useDefaultLayout` keyed on the id),
 * which is a view preference, so it persists while the tree itself never does.
 */
export function WorkspaceView({
  workspaceId,
  transferDialogs,
}: {
  workspaceId: string;
  transferDialogs?: TransferDialogs;
}) {
  const { t } = useTranslation("translation", { keyPrefix: "apiClient.welcome" });
  const { t: tCommon } = useTranslation("translation", { keyPrefix: "apiClient.common" });
  const { t: tSchemas } = useTranslation("translation", { keyPrefix: "apiClient.schemas" });
  const { t: tMock } = useTranslation("translation", { keyPrefix: "apiClient.mock" });
  const open = useApiClient((state) => state.openWorkspace);
  const tree = useApiClient((state) => state.tree);
  const openLoading = useApiClient((state) => state.openLoading);
  const openError = useApiClient((state) => state.openError);
  const activeSchemaTab = useApiClient((state) => state.activeSchemaTab);
  const openSchemaTabs = useApiClient((state) => state.openSchemaTabs);
  const selectSchemaTab = useApiClient((state) => state.selectSchemaTab);
  const closeSchemaTab = useApiClient((state) => state.closeSchemaTab);
  const mockStatus = useApiClient((state) => state.mockStatus);
  useApiClientSaveShortcut();

  const layoutId = useMemo(() => `api-client-layout:${workspaceId}`, [workspaceId]);
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id: layoutId });
  const [environmentOpen, setEnvironmentOpen] = useState(false);
  const [localTransferDialogs, setLocalTransferDialogs] = useState<TransferDialogs>({
    allFormatImportOpen: false,
    onAllFormatImportOpenChange: (open) =>
      setLocalTransferDialogs((current) => ({ ...current, allFormatImportOpen: open })),
    exportOpen: false,
    onExportOpenChange: (open) =>
      setLocalTransferDialogs((current) => ({ ...current, exportOpen: open })),
    exportSource: { scope: "workspace", collectionId: null, requestId: null },
    onExportSourceChange: (source) =>
      setLocalTransferDialogs((current) => ({ ...current, exportSource: source })),
    codegenOpen: false,
    onCodegenOpenChange: (open) =>
      setLocalTransferDialogs((current) => ({ ...current, codegenOpen: open })),
    codegenRequestId: null,
    onCodegenRequestIdChange: (requestId) =>
      setLocalTransferDialogs((current) => ({ ...current, codegenRequestId: requestId })),
  });
  const handleCollectionExport = useCallback(
    (target: string | { scope: "request"; requestId: string }) => {
      const source: ExportSource =
        typeof target === "string"
          ? { scope: "collection", collectionId: target, requestId: null }
          : { scope: "request", collectionId: null, requestId: target.requestId };
      setLocalTransferDialogs((current) => ({
        ...current,
        exportSource: source,
        exportOpen: true,
      }));
    },
    []
  );
  const handleCollectionCodegen = useCallback((requestId?: string) => {
    setLocalTransferDialogs((current) => ({
      ...current,
      codegenRequestId: requestId ?? null,
      codegenOpen: true,
    }));
  }, []);
  const activeDialogs = transferDialogs ?? localTransferDialogs;

  useEffect(() => {
    void open(workspaceId).catch(() => undefined);
  }, [open, workspaceId]);

  if (openError && !tree) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <span aria-hidden className="bg-muted text-muted-foreground rounded-lg p-2.5">
          <AlertCircle className="size-5" />
        </span>
        <div>
          <p className="text-sm font-medium">{t("openFailed.title")}</p>
          <p className="text-muted-foreground mt-1 text-xs">{t("openFailed.description")}</p>
          <p className="text-muted-foreground mt-1 text-[11px] break-words">{openError}</p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void open(workspaceId).catch(() => undefined)}
          >
            {tCommon("actions.retry")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => void showApiHome()}>
            {t("openFailed.home")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="border-border flex h-9 shrink-0 items-center gap-2 border-b px-3">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">
          {tree?.name ?? t("window.loading")}
        </span>
        {openLoading ? (
          <Loader2 className="text-muted-foreground size-3.5 shrink-0 animate-spin" />
        ) : null}
        {tree ? (
          <div className="flex shrink-0 items-center gap-2">
            <span
              className="text-muted-foreground text-[11px]"
              title={mockStatus.error ?? undefined}
            >
              {mockStatus.running ? tMock("statusRunning") : tMock("statusStopped")}
            </span>
            <EnvironmentBar onManage={() => setEnvironmentOpen(true)} />
          </div>
        ) : null}
      </div>
      <EnvironmentDialog open={environmentOpen} onOpenChange={setEnvironmentOpen} />
      <TransferDialogHost {...activeDialogs} workspaceId={workspaceId} />
      {tree ? (
        <div className="border-border flex h-8 shrink-0 items-center gap-1 border-b px-2">
          <button
            type="button"
            onClick={() => selectSchemaTab(null)}
            className={
              activeSchemaTab === null
                ? "bg-muted text-foreground rounded px-2 py-0.5 text-xs font-medium"
                : "text-muted-foreground hover:text-foreground rounded px-2 py-0.5 text-xs"
            }
          >
            {tCommon("labels.request")}
          </button>
          {openSchemaTabs.map((name) => (
            <span
              key={name}
              className={
                activeSchemaTab === name
                  ? "bg-muted text-foreground flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium"
                  : "text-muted-foreground hover:text-foreground flex items-center gap-1 rounded px-2 py-0.5 text-xs"
              }
            >
              <button type="button" onClick={() => selectSchemaTab(name)}>
                {tSchemas("tabLabel", { name })}
              </button>
              <button
                type="button"
                onClick={() => closeSchemaTab(name)}
                aria-label={tSchemas("closeTab", { name })}
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <div className="min-h-0 flex-1">
        <Group className="h-full" defaultLayout={defaultLayout} onLayoutChanged={onLayoutChanged}>
          <Panel
            id="collection"
            defaultSize={`${COLLECTION_DEFAULT_SIZE}`}
            minSize="14"
            className="h-full overflow-hidden"
          >
            <CollectionPane
              onExport={handleCollectionExport}
              onGenerateCode={handleCollectionCodegen}
            />
          </Panel>
          <Separator className="bg-border w-px" />
          <Panel id="request" defaultSize="38" minSize="24" className="h-full overflow-hidden">
            {activeSchemaTab === null ? (
              <RequestPane />
            ) : (
              /* F2 mounts the model detail tab (SchemaTab) here. */
              <div className="text-muted-foreground flex h-full items-center justify-center p-4 text-xs">
                {tSchemas("tabLabel", { name: activeSchemaTab })}
              </div>
            )}
          </Panel>
          <Separator className="bg-border w-px" />
          <Panel
            id="response"
            defaultSize={`${RESPONSE_DEFAULT_SIZE}`}
            minSize="24"
            className="h-full overflow-hidden"
          >
            {activeSchemaTab === null ? <ResponsePane /> : null}
          </Panel>
        </Group>
      </div>
    </div>
  );
}

export default WorkspaceView;
