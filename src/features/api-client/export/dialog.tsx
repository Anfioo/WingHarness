import { useCallback, useEffect, useMemo, useState } from "react";
import { save as savePath } from "@tauri-apps/plugin-dialog";
import { AlertTriangle, Download, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { Input } from "@/components/ui/input";
import { apiExportBuild, apiExportWriteFile } from "@/commands";
import { pickEnvironment, useApiClient } from "@/features/api-client/store";
import { variablesToMap } from "@/lib/api-core/template";
import type { ExportOptions, ExportSource } from "@/lib/api-core/types";

/** The six collection/request export formats supported by the engine. */
const EXPORT_FORMATS = [
  "kivo",
  "postman",
  "openapi3.0",
  "swagger2.0",
  "insomnia",
  "bruno",
] as const;

type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** Props of the export dialog (F2 frozen contract). */
export interface ExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  /** A request id exports one request; otherwise the scope selects collections/the workspace. */
  source: ExportSource;
}

/** Translate a command error into a stable `apiClient.transfer.errors.*` key. */
function errorKeyOf(error: unknown): string {
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  if (code === "conflict") return "apiClient.transfer.errors.conflict";
  const message =
    error && typeof error === "object" && "message" in error
      ? String((error as { message?: unknown }).message ?? "").toLowerCase()
      : error instanceof Error
        ? error.message.toLowerCase()
        : "";
  if (message.includes("nothing to export") || message.includes("no exportable")) {
    return "apiClient.transfer.errors.noExportable";
  }
  if (message.includes("unsupported") || message.includes("unknown export format")) {
    return "apiClient.transfer.errors.unsupportedFormat";
  }
  return "apiClient.transfer.errors.parseFailed";
}

/** Extension used by the save picker for a format/YAML combination. */
function extensionFor(format: ExportFormat, yaml: boolean): string {
  if (format === "bruno") return "yml";
  if (yaml && (format === "openapi3.0" || format === "swagger2.0")) return "yaml";
  return "json";
}

/**
 * Build a collection/request export in one of six formats, with optional
 * redaction and an explicit confirmation step when plain-text credentials are
 * detected in the exported requests.
 */
export function ExportDialog({ open, onOpenChange, workspaceId, source }: ExportDialogProps) {
  const { t } = useTranslation("translation");
  const tree = useApiClient((state) => state.tree);
  const activeEnvironmentId = useApiClient((state) => state.activeEnvironmentId);

  const [format, setFormat] = useState<ExportFormat>("kivo");
  const [yaml, setYaml] = useState(false);
  const [excludeEnvContainedFields, setExcludeEnvContainedFields] = useState(true);
  const [replaceEnvVarsWithValues, setReplaceEnvVarsWithValues] = useState(false);
  const [filename, setFilename] = useState("");
  const [built, setBuilt] = useState<{
    content: string;
    filename: string;
    warningPlainCredentials: boolean;
  } | null>(null);
  const [warningAcknowledged, setWarningAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  // The source object is rebuilt by the caller on each render; depend on its
  // stable fields so an unrelated parent render never invalidates the preview.
  const sourceKey = `${source.scope}:${source.collectionId ?? ""}:${source.requestId ?? ""}`;
  const sourceOptions = useMemo<ExportSource>(
    () => ({
      scope: source.scope,
      collectionId: source.collectionId ?? null,
      requestId: source.requestId ?? null,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sourceKey]
  );

  useEffect(() => {
    if (!open) return;
    setFormat("kivo");
    setYaml(false);
    setExcludeEnvContainedFields(true);
    setReplaceEnvVarsWithValues(false);
    setFilename("");
    setBuilt(null);
    setWarningAcknowledged(false);
    setBusy(false);
    setErrorKey(null);
  }, [open, sourceKey]);

  // Changing an option invalidates a preview built with older settings.
  useEffect(() => {
    setBuilt(null);
    setWarningAcknowledged(false);
    setErrorKey(null);
  }, [format, yaml, excludeEnvContainedFields, replaceEnvVarsWithValues]);

  const buildOptions = useCallback(
    (): ExportOptions => ({
      format,
      yaml: format === "bruno" ? false : yaml,
      excludeEnvContainedFields,
      replaceEnvVarsWithValues,
      envVars: variablesToMap(pickEnvironment(tree, activeEnvironmentId)?.variables ?? []),
    }),
    [format, yaml, excludeEnvContainedFields, replaceEnvVarsWithValues, tree, activeEnvironmentId]
  );

  // Build the document when the dialog opens so the credential warning is visible upfront.
  useEffect(() => {
    if (!open || built || busy || errorKey) return;
    let active = true;
    setBusy(true);
    apiExportBuild(workspaceId, sourceOptions, buildOptions())
      .then((result) => {
        if (!active) return;
        setBuilt({
          content: result.content,
          filename: result.filename,
          warningPlainCredentials: result.warningPlainCredentials,
        });
        setFilename(result.filename);
      })
      .catch((error) => {
        console.error("Failed to build the export document:", error);
        if (active) setErrorKey(errorKeyOf(error));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
    // `built`, `busy` and `errorKey` are guards, not inputs; option changes reset them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, workspaceId, sourceOptions, buildOptions]);

  const effectiveYaml = format === "bruno" ? false : yaml;
  const extension = extensionFor(format, effectiveYaml);
  const allowSave =
    built !== null &&
    !busy &&
    filename.trim() !== "" &&
    (!built.warningPlainCredentials || warningAcknowledged);

  const confirmExport = async () => {
    if (!built || busy || !allowSave) return;
    setBusy(true);
    setErrorKey(null);
    try {
      if (built.warningPlainCredentials && !warningAcknowledged) {
        setErrorKey("apiClient.transfer.errors.plainCredentials");
        return;
      }
      const target = await savePath({
        defaultPath: filename.trim(),
        filters: [{ name: t(`apiClient.transfer.format.${format}`), extensions: [extension] }],
      });
      if (!target) return;
      try {
        await apiExportWriteFile(target, built.content);
      } catch (error) {
        console.error("Failed to write the export file:", error);
        const message =
          error && typeof error === "object" && "message" in error
            ? String((error as { message?: unknown }).message ?? "").toLowerCase()
            : error instanceof Error
              ? error.message.toLowerCase()
              : "";
        setErrorKey(
          message.includes("8 mib") || message.includes("exceed") || message.includes("limit is")
            ? "apiClient.transfer.errors.tooLarge"
            : "apiClient.transfer.errors.parseFailed"
        );
        return;
      }
      toast.success(t("apiClient.transfer.export.success", { name: target }));
      onOpenChange(false);
    } catch (error) {
      console.error("Failed to export the file:", error);
      setErrorKey("apiClient.transfer.errors.parseFailed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden">
        <DialogHeader>
          <DialogTitle>{t("apiClient.transfer.export.title")}</DialogTitle>
          <DialogDescription>{t("apiClient.transfer.export.description")}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 space-y-4 overflow-y-auto pr-1">
          <div className="space-y-1.5">
            <label className="text-xs font-medium" htmlFor="api-export-format">
              {t("apiClient.transfer.export.formatLabel")}
            </label>
            <select
              id="api-export-format"
              value={format}
              onChange={(event) => setFormat(event.target.value as ExportFormat)}
              disabled={busy}
              className="border-input bg-background h-8 w-full rounded-md border px-2 text-xs"
            >
              {EXPORT_FORMATS.map((option) => (
                <option key={option} value={option}>
                  {t(`apiClient.transfer.format.${option}`)}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="flex items-center gap-2 text-xs font-medium">
              <Checkbox
                checked={format === "bruno" ? true : effectiveYaml}
                disabled={busy || format === "bruno"}
                onCheckedChange={(checked) => setYaml(checked === true)}
              />
              {t("apiClient.transfer.export.yamlLabel")}
            </label>
            {format === "bruno" ? (
              <p className="text-muted-foreground text-[11px]">
                {t("apiClient.transfer.export.yamlHint")}
              </p>
            ) : null}
          </div>

          <div className="space-y-2">
            <label className="flex items-start gap-2 text-xs">
              <Checkbox
                checked={excludeEnvContainedFields}
                disabled={busy}
                onCheckedChange={(checked) => setExcludeEnvContainedFields(checked === true)}
              />
              <span className="leading-4">
                {t("apiClient.transfer.export.excludeEnvContainedFields")}
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs">
              <Checkbox
                checked={replaceEnvVarsWithValues}
                disabled={busy}
                onCheckedChange={(checked) => setReplaceEnvVarsWithValues(checked === true)}
              />
              <span className="leading-4">
                {t("apiClient.transfer.export.replaceEnvVarsWithValues")}
              </span>
            </label>
          </div>

          {built?.warningPlainCredentials ? (
            <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5">
              <p className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-400">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <span>{t("apiClient.transfer.export.plainCredentialsWarning")}</span>
              </p>
              <label className="flex items-center gap-2 text-xs">
                <Checkbox
                  checked={warningAcknowledged}
                  disabled={busy}
                  onCheckedChange={(checked) => setWarningAcknowledged(checked === true)}
                />
                <span>{t("apiClient.common.actions.confirm")}</span>
              </label>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <label className="text-xs font-medium" htmlFor="api-export-filename">
              {t("apiClient.transfer.export.filenameLabel")}
            </label>
            <Input
              id="api-export-filename"
              value={filename}
              onChange={(event) => setFilename(event.target.value)}
              placeholder={t("apiClient.transfer.export.filenamePlaceholder")}
              className="h-8 text-sm"
              disabled={busy || !built}
              spellCheck={false}
            />
          </div>

          {errorKey ? (
            <p className="text-destructive flex items-start gap-1.5 text-xs" role="alert">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>{t(errorKey)}</span>
            </p>
          ) : null}
        </div>

        <DialogFooter className="shrink-0">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("apiClient.common.actions.cancel")}
          </Button>
          <Button onClick={() => void confirmExport()} disabled={!allowSave}>
            {busy ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Download className="size-3.5" />
            )}
            {busy
              ? t("apiClient.transfer.export.exporting")
              : t("apiClient.transfer.export.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default ExportDialog;
