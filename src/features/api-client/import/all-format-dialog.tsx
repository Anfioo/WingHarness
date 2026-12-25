import { useCallback, useEffect, useMemo, useState } from "react";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { AlertTriangle, ArrowLeft, FileJson2, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { Input } from "@/components/ui/input";
import {
  apiFetchSpecUrl,
  apiImportApply,
  apiImportParse,
  apiReadTextFile,
  apiWorkspaceLoad,
} from "@/commands";
import { useApiClient } from "@/features/api-client/store";
import { fromCurlRequest } from "@/lib/api-core/kivo/adapter";
import { parseCurlCommand } from "@/lib/api-core/kivo/http-ui";
import { parseOpenApiDocument } from "@/lib/api-core/openapi";
import { newId } from "@/lib/api-core/request-model";
import type { CollectionNode, ImportParseResult, KivoImportTarget } from "@/lib/api-core/types";
import { summarizeAllFormat, sourceBaseName } from "./summary";

/** Largest document accepted from a local file or URL, matching `MAX_TEXT_BYTES`. */
const MAX_TEXT_BYTES = 8 * 1024 * 1024;

type ImportSource = "file" | "url" | "curl";

/** Where an imported collection is merged, matching `KivoImportTarget.scope`. */
type ImportScope = "newWorkspace" | "workspace" | "collection" | "folder" | "request";

/** Props of the all-format import dialog (F1 frozen contract). */
export interface AllFormatImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** null = new workspace; otherwise import into that workspace. */
  workspaceId: string | null;
  /** Default target collection or folder id when opened from a context menu. */
  targetCollectionId?: string;
  onImported: (workspaceId: string) => void;
}

/** String keys of a Tauri command error (`{ code, message }`). */
interface CommandError {
  code?: unknown;
  message?: unknown;
}

/** Translate a command error into a stable `apiClient.transfer.errors.*` key. */
function errorKeyOf(error: unknown): string {
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as CommandError).code ?? "")
      : "";
  if (code === "conflict") return "apiClient.transfer.import.conflict";
  const text =
    error && typeof error === "object" && "message" in error
      ? String((error as CommandError).message ?? "").toLowerCase()
      : error instanceof Error
        ? error.message.toLowerCase()
        : "";
  if (text.includes("8 mib") || text.includes("exceed") || text.includes("limit is")) {
    return "apiClient.transfer.errors.tooLarge";
  }
  return "apiClient.transfer.errors.parseFailed";
}

/** Which OpenAPI-family generation a document declares, or `null` (A9). */
function openApiVersionOf(text: string): "openapi3" | "swagger2" | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    const openapi = typeof record.openapi === "string" ? record.openapi : "";
    const swagger = typeof record.swagger === "string" ? record.swagger : "";
    if (openapi.startsWith("3")) return "openapi3";
    if (swagger.startsWith("2")) return "swagger2";
    return null;
  } catch {
    return null;
  }
}

/** A node in the target-picker tree, paired with its `collectionId`. */
interface TargetOption {
  id: string;
  name: string;
  depth: number;
  kind: "collection" | "folder" | "request";
}

/** Flatten a workspace's collection tree into indented target options. */
function flattenTargets(collections: CollectionNode[]): TargetOption[] {
  const options: TargetOption[] = [];
  const visit = (node: CollectionNode, depth: number, kind: "collection" | "folder") => {
    options.push({ id: node.id, name: node.name, depth, kind });
    for (const request of node.requests) {
      options.push({ id: request.id, name: request.name, depth: depth + 1, kind: "request" });
    }
    for (const child of node.children) visit(child, depth + 1, "folder");
  };
  for (const collection of collections) visit(collection, 0, "collection");
  return options;
}

/**
 * Import a collection file, spec URL or pasted cURL command in any supported
 * format. Previews the parsed result, lets the user choose the merge target and
 * applies it with `expectedRevision` for optimistic concurrency.
 */
export function AllFormatImportDialog({
  open,
  onOpenChange,
  workspaceId,
  targetCollectionId,
  onImported,
}: AllFormatImportDialogProps) {
  const { t } = useTranslation("translation");
  const tree = useApiClient((state) => state.tree);
  const createWorkspace = useApiClient((state) => state.createWorkspace);

  const [source, setSource] = useState<ImportSource>("file");
  const [path, setPath] = useState("");
  const [url, setUrl] = useState("");
  const [curl, setCurl] = useState("");
  const [scope, setScope] = useState<ImportScope>("newWorkspace");
  const [targetId, setTargetId] = useState("");
  const [prefix, setPrefix] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [content, setContent] = useState("");
  const [curlTargetName, setCurlTargetName] = useState("");
  const [preview, setPreview] = useState<ImportParseResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  const scopes = useMemo<ImportScope[]>(
    () =>
      workspaceId === null ? ["newWorkspace"] : ["workspace", "collection", "folder", "request"],
    [workspaceId]
  );
  const targetOptions = useMemo(() => flattenTargets(tree?.collections ?? []), [tree]);

  useEffect(() => {
    if (!open) return;
    setSource("file");
    setPath("");
    setUrl("");
    setCurl("");
    setPrefix("");
    setBaseUrl("");
    setContent("");
    setCurlTargetName(t("apiClient.transfer.import.curlCollection"));
    setPreview(null);
    setBusy(false);
    setErrorKey(null);
    const initial: ImportScope = workspaceId === null ? "newWorkspace" : "workspace";
    setScope(initial);
    setTargetId(targetCollectionId ?? "");
  }, [open, workspaceId, targetCollectionId, t]);

  // Editing the source or target invalidates a preview from another input.
  useEffect(() => {
    setPreview(null);
    setErrorKey(null);
  }, [source, path, url, curl, scope, targetId]);

  const effectiveWorkspaceName = useMemo(() => {
    const raw = source === "file" ? path : source === "url" ? url : "";
    if (raw.trim()) return sourceBaseName(raw, t("apiClient.import.defaultName"));
    return t("apiClient.import.defaultName");
  }, [source, path, url, t]);

  const effectiveTargetId =
    targetId ||
    (scope === "collection"
      ? (targetOptions.find((option) => option.kind === "collection")?.id ?? "")
      : (targetOptions.find((option) => option.kind === "folder")?.id ?? ""));

  const currentValue = source === "file" ? path : source === "url" ? url : curl;

  const browse = useCallback(async () => {
    const picked = await pickFile({
      multiple: false,
      filters: [
        {
          name: t("apiClient.transfer.import.title"),
          extensions: ["json", "yaml", "yml", "txt", "curl"],
        },
      ],
    });
    if (typeof picked === "string") setPath(picked);
  }, [t]);

  const readSource = useCallback(async (): Promise<string> => {
    if (source === "curl") return curl.trim();
    const trimmed = source === "file" ? path.trim() : url.trim();
    if (!trimmed) return "";
    const text =
      source === "file"
        ? (await apiReadTextFile(trimmed)).text
        : (await apiFetchSpecUrl(trimmed)).text;
    if (new TextEncoder().encode(text).byteLength > MAX_TEXT_BYTES) {
      throw new Error("The document exceeds the 8 MiB limit.");
    }
    return text;
  }, [source, path, url, curl]);

  const makeTarget = useCallback(
    (namePrefix: string): KivoImportTarget => ({
      scope: scope === "newWorkspace" ? "workspace" : scope,
      collectionId:
        scope === "collection" || scope === "folder" || scope === "request"
          ? effectiveTargetId || null
          : null,
      namePrefix,
    }),
    [scope, effectiveTargetId]
  );

  const buildCurlPreview = useCallback(
    (text: string, collectionName: string): ImportParseResult => {
      const parsed = parseCurlCommand(text);
      if (!parsed || !parsed.url) throw new Error("Invalid cURL command.");
      const request = fromCurlRequest(parsed, t("apiClient.common.labels.request"));
      const collection: CollectionNode = {
        id: newId(),
        name: collectionName,
        children: [],
        requests: [request],
      };
      return {
        detectedFormat: "curl",
        result: { collections: [collection], warnings: [], baseUrl: "" },
        warnings: [],
        skippedNonHttp: 0,
      };
    },
    [t]
  );

  const readAndPreview = useCallback(async () => {
    if (busy || !currentValue.trim()) return;
    setBusy(true);
    setErrorKey(null);
    try {
      const text = await readSource();
      if (!text.trim()) {
        setErrorKey("apiClient.transfer.errors.parseFailed");
        return;
      }
      setContent(text);
      setPreview(null);
      let parsed: ImportParseResult;
      if (source === "curl") {
        const name =
          (targetCollectionId
            ? targetOptions.find((option) => option.id === targetCollectionId)?.name
            : null) || t("apiClient.transfer.import.curlCollection");
        setCurlTargetName(name);
        parsed = buildCurlPreview(text, name);
      } else if (openApiVersionOf(text)) {
        const result = parseOpenApiDocument(text);
        parsed = {
          detectedFormat: openApiVersionOf(text) ?? "openapi3",
          result,
          warnings: result.warnings,
          skippedNonHttp: 0,
        };
      } else {
        parsed = await apiImportParse(text, makeTarget(prefix.trim()));
      }
      setPreview(parsed);
      setBaseUrl(parsed.result.baseUrl);
    } catch (error) {
      console.error("Failed to preview the import:", error);
      setErrorKey(errorKeyOf(error));
    } finally {
      setBusy(false);
    }
  }, [
    busy,
    currentValue,
    readSource,
    source,
    buildCurlPreview,
    makeTarget,
    prefix,
    t,
    targetCollectionId,
    targetOptions,
  ]);

  const confirmImport = useCallback(async () => {
    const parsed = preview;
    if (!parsed || busy) return;
    setBusy(true);
    setErrorKey(null);
    let createdId: string | null = null;
    try {
      const options = {
        namePrefix: prefix.trim(),
        baseUrl: baseUrl.trim(),
      };
      let targetWorkspaceId: string;
      let expectedRevision: number | null;
      if (workspaceId === null) {
        const meta = await createWorkspace(effectiveWorkspaceName.trim());
        createdId = meta.id;
        targetWorkspaceId = meta.id;
        expectedRevision = null;
      } else {
        const loaded = await apiWorkspaceLoad(workspaceId);
        targetWorkspaceId = workspaceId;
        expectedRevision = loaded.revision;
      }
      const applied = await apiImportApply(
        targetWorkspaceId,
        parsed.result,
        options,
        expectedRevision
      );
      await useApiClient.getState().loadWorkspaces();
      onImported(targetWorkspaceId);
      toast.success(t("apiClient.transfer.import.success", { count: applied.added }));
      onOpenChange(false);
    } catch (error) {
      console.error("Failed to apply the import:", error);
      setErrorKey(errorKeyOf(error));
      if (createdId) {
        await useApiClient
          .getState()
          .deleteWorkspace(createdId)
          .catch(() => undefined);
        createdId = null;
      }
    } finally {
      setBusy(false);
    }
  }, [
    preview,
    busy,
    prefix,
    baseUrl,
    workspaceId,
    createWorkspace,
    effectiveWorkspaceName,
    onImported,
    onOpenChange,
    t,
  ]);

  // Re-parse the already-read content when the target prefix or target changes.
  const reparseContent = useCallback(
    (nextPrefix: string) => {
      if (!content || source === "curl" || openApiVersionOf(content)) return;
      void apiImportParse(content, makeTarget(nextPrefix.trim()))
        .then((parsed) => {
          setPreview(parsed);
          setBaseUrl(parsed.result.baseUrl);
          setErrorKey(null);
        })
        .catch((error) => {
          console.error("Failed to re-parse the import:", error);
          setErrorKey(errorKeyOf(error));
        });
    },
    [content, source, makeTarget]
  );

  const onPrefixChange = (next: string) => {
    setPrefix(next);
    reparseContent(next);
  };

  const onScopeChange = (next: ImportScope) => {
    setScope(next);
    setErrorKey(null);
    if (next === "newWorkspace") {
      setTargetId("");
      reparseContent(prefix);
    }
  };

  const onTargetChange = (next: string) => {
    setTargetId(next);
    reparseContent(prefix);
  };

  const summary = useMemo(() => (preview ? summarizeAllFormat(preview) : null), [preview]);
  const formatKey = summary ? `apiClient.transfer.format.${summary.detectedFormat}` : "";
  const formatLabel =
    summary && t(formatKey, { defaultValue: "" }) ? t(formatKey) : (summary?.detectedFormat ?? "");
  const needsTarget = scope === "collection" || scope === "folder" || scope === "request";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden">
        <DialogHeader>
          <DialogTitle>{t("apiClient.transfer.import.title")}</DialogTitle>
          <DialogDescription>{t("apiClient.transfer.import.description")}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 space-y-4 overflow-y-auto pr-1">
          {preview && summary ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="bg-primary/10 text-primary flex size-8 shrink-0 items-center justify-center rounded-md">
                  <FileJson2 className="size-4" />
                </span>
                <span className="text-xs font-medium">
                  {t("apiClient.transfer.import.detectedFormat")}
                </span>
                <Badge variant="secondary" className="text-[10px]">
                  {formatLabel}
                </Badge>
                {source === "curl" ? (
                  <span className="text-muted-foreground truncate text-xs">{curlTargetName}</span>
                ) : null}
                <Badge variant="secondary" className="text-[10px]">
                  {t("apiClient.transfer.import.collections", { count: summary.collectionCount })}
                </Badge>
                <Badge variant="secondary" className="text-[10px]">
                  {t("apiClient.transfer.import.requests", { count: summary.requestCount })}
                </Badge>
              </div>

              {summary.skippedNonHttp > 0 ? (
                <p className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  {t("apiClient.transfer.import.skippedNonHttp", {
                    count: summary.skippedNonHttp,
                  })}
                </p>
              ) : null}

              {summary.warnings.length > 0 ? (
                <div className="space-y-1">
                  <p className="text-xs font-medium">
                    {t("apiClient.transfer.import.warnings", { count: summary.warnings.length })}
                  </p>
                  <ul className="text-muted-foreground max-h-28 space-y-1 overflow-auto text-xs">
                    {summary.warnings.map((warning, index) => (
                      <li key={index} className="flex min-w-0 gap-1.5">
                        <AlertTriangle className="mt-0.5 size-3 shrink-0 text-amber-500" />
                        <span className="min-w-0 break-words">{warning}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="space-y-1.5">
                <label className="text-xs font-medium" htmlFor="api-transfer-scope">
                  {t("apiClient.transfer.import.scopeLabel")}
                </label>
                <select
                  id="api-transfer-scope"
                  value={scope}
                  onChange={(event) => onScopeChange(event.target.value as ImportScope)}
                  className="border-input bg-background h-8 w-full rounded-md border px-2 text-xs"
                  disabled={busy}
                >
                  {scopes.map((option) => (
                    <option key={option} value={option}>
                      {t(`apiClient.transfer.target.${option}`)}
                    </option>
                  ))}
                </select>
              </div>

              {needsTarget ? (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium" htmlFor="api-transfer-target">
                    {t(`apiClient.transfer.target.${scope}`)}
                  </label>
                  <select
                    id="api-transfer-target"
                    value={effectiveTargetId}
                    onChange={(event) => onTargetChange(event.target.value)}
                    className="border-input bg-background h-8 w-full rounded-md border px-2 text-xs"
                    disabled={busy || targetOptions.length === 0}
                  >
                    {targetOptions.length === 0 ? (
                      <option value="">{t("apiClient.common.actions.empty")}</option>
                    ) : (
                      targetOptions.map((option) => (
                        <option key={option.id} value={option.id}>
                          {"\u00A0\u00A0".repeat(option.depth)}
                          {option.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              ) : null}

              <div className="space-y-1.5">
                <label className="text-xs font-medium" htmlFor="api-transfer-prefix">
                  {t("apiClient.transfer.import.namePrefixLabel")}
                </label>
                <Input
                  id="api-transfer-prefix"
                  value={prefix}
                  onChange={(event) => onPrefixChange(event.target.value)}
                  placeholder={t("apiClient.transfer.import.namePrefixPlaceholder")}
                  className="h-8 text-sm"
                  disabled={busy}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium" htmlFor="api-transfer-base-url">
                  {t("apiClient.import.preview.baseUrlLabel")}
                </label>
                <Input
                  id="api-transfer-base-url"
                  value={baseUrl}
                  onChange={(event) => setBaseUrl(event.target.value)}
                  placeholder={t("apiClient.import.preview.baseUrlPlaceholder")}
                  className="h-8 text-sm"
                  spellCheck={false}
                  disabled={busy}
                />
                <p className="text-muted-foreground text-[11px]">
                  {t("apiClient.import.preview.baseUrlHint")}
                </p>
              </div>

              {errorKey ? (
                <p className="text-destructive flex items-start gap-1.5 text-xs" role="alert">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  <span>{t(errorKey)}</span>
                </p>
              ) : null}
            </>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                {(["file", "url", "curl"] as const).map((option) => (
                  <Button
                    key={option}
                    type="button"
                    size="sm"
                    variant={source === option ? "secondary" : "ghost"}
                    onClick={() => setSource(option)}
                    disabled={busy}
                  >
                    {t(`apiClient.transfer.source.${option}`)}
                  </Button>
                ))}
              </div>

              {source === "file" ? (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium" htmlFor="api-transfer-path">
                    {t("apiClient.import.pathLabel")}
                  </label>
                  <div className="flex gap-2">
                    <Input
                      id="api-transfer-path"
                      value={path}
                      onChange={(event) => setPath(event.target.value)}
                      placeholder={t("apiClient.import.pathPlaceholder")}
                      className="h-8 text-sm"
                      disabled={busy}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      onClick={() => void browse()}
                      disabled={busy}
                    >
                      {t("apiClient.import.browse")}
                    </Button>
                  </div>
                </div>
              ) : source === "url" ? (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium" htmlFor="api-transfer-url">
                    {t("apiClient.import.urlLabel")}
                  </label>
                  <Input
                    id="api-transfer-url"
                    value={url}
                    onChange={(event) => setUrl(event.target.value)}
                    placeholder={t("apiClient.import.urlPlaceholder")}
                    className="h-8 text-sm"
                    spellCheck={false}
                    disabled={busy}
                  />
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium" htmlFor="api-transfer-curl">
                    {t("apiClient.transfer.import.contentLabel")}
                  </label>
                  <textarea
                    id="api-transfer-curl"
                    value={curl}
                    onChange={(event) => setCurl(event.target.value)}
                    placeholder={t("apiClient.transfer.import.contentPlaceholder")}
                    rows={5}
                    spellCheck={false}
                    disabled={busy}
                    className="border-input bg-background focus-visible:ring-ring w-full rounded-md border p-2 font-mono text-xs focus-visible:ring-1 focus-visible:outline-none"
                  />
                </div>
              )}

              {workspaceId === null ? (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium" htmlFor="api-transfer-name">
                    {t("apiClient.import.nameLabel")}
                  </label>
                  <Input
                    id="api-transfer-name"
                    value={effectiveWorkspaceName}
                    readOnly
                    className="h-8 text-sm"
                  />
                </div>
              ) : null}

              {errorKey ? (
                <p className="text-destructive flex items-start gap-1.5 text-xs" role="alert">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  <span>{t(errorKey)}</span>
                </p>
              ) : null}
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0">
          {preview ? (
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  setPreview(null);
                  setErrorKey(null);
                }}
                disabled={busy}
              >
                <ArrowLeft className="size-3.5" />
                {t("apiClient.import.actions.back")}
              </Button>
              <Button
                onClick={() => void confirmImport()}
                disabled={busy || (needsTarget && !effectiveTargetId)}
              >
                {busy ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" />
                    {t("apiClient.transfer.import.importing")}
                  </>
                ) : (
                  t("apiClient.transfer.import.confirm")
                )}
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
                {t("apiClient.import.actions.cancel")}
              </Button>
              <Button onClick={() => void readAndPreview()} disabled={busy || !currentValue.trim()}>
                {busy ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" />
                    {t("apiClient.transfer.import.previewing")}
                  </>
                ) : (
                  t("apiClient.transfer.import.preview")
                )}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default AllFormatImportDialog;
