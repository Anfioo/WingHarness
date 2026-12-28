import { useCallback, useEffect, useMemo, useState } from "react";
import { save as savePath } from "@tauri-apps/plugin-dialog";
import { AlertTriangle, Check, Code2, Copy, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { apiExportWriteFile } from "@/commands";
import { codegenRequest } from "@/lib/api-core/kivo/adapter";
import { codegenLanguageOptions, generateCodeSnippet } from "@/lib/api-core/kivo/http-ui.js";
import { variablesToMap } from "@/lib/api-core/template";
import type { RequestDef } from "@/lib/api-core/types";
import { pickEnvironment, useApiClient } from "@/features/api-client/store";

/** Extension used when saving a snippet for a generated language. */
const LANGUAGE_EXTENSIONS: Record<string, string> = {
  shell: "sh",
  javascript: "js",
  nodejs: "js",
  python: "py",
  powershell: "ps1",
  go: "go",
  java: "java",
  csharp: "cs",
  php: "php",
  ruby: "rb",
  swift: "swift",
  c: "c",
};

/** Props of the code generation dialog (F2 frozen contract). */
export interface CodegenDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  request: RequestDef | null;
}

/** Translate a command error into a stable `apiClient.transfer.errors.*` key. */
function errorKeyOf(error: unknown): string {
  const message =
    error && typeof error === "object" && "message" in error
      ? String((error as { message?: unknown }).message ?? "").toLowerCase()
      : error instanceof Error
        ? error.message.toLowerCase()
        : "";
  if (message.includes("8 mib") || message.includes("exceed") || message.includes("limit is")) {
    return "apiClient.transfer.errors.tooLarge";
  }
  return "apiClient.transfer.errors.parseFailed";
}

/**
 * Generate a code snippet for the current request in one of Kivo's 12
 * languages, with clipboard copy and save-to-file actions.
 */
export function CodegenDialog({ open, onOpenChange, request }: CodegenDialogProps) {
  const { t } = useTranslation("translation");
  const tree = useApiClient((state) => state.tree);
  const activeEnvironmentId = useApiClient((state) => state.activeEnvironmentId);
  const environment = pickEnvironment(tree, activeEnvironmentId);
  const envVars = useMemo(() => variablesToMap(environment?.variables ?? []), [environment]);

  const [language, setLanguage] = useState("shell");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setCopied(false);
    setBusy(false);
    setErrorKey(null);
  }, [open, request?.id, language]);

  const snippet = useMemo(() => {
    if (!request) return "";
    try {
      return generateCodeSnippet(codegenRequest(request, envVars), language, {
        envVars: { merged: envVars },
      });
    } catch (error) {
      console.error("Failed to generate the code snippet:", error);
      return "";
    }
  }, [request, language, envVars]);

  const copySnippet = useCallback(async () => {
    if (!snippet) return;
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      toast.success(t("apiClient.common.actions.copied"));
    } catch (error) {
      console.error("Failed to copy the code snippet:", error);
      toast.error(t("apiClient.common.actions.error"));
    }
  }, [snippet, t]);

  const saveSnippet = async () => {
    if (!request || !snippet || busy) return;
    const extension = LANGUAGE_EXTENSIONS[language] ?? "txt";
    const baseName = request.name.trim().replace(/[\\/:*?"<>|]/g, "_") || "request";
    setBusy(true);
    setErrorKey(null);
    try {
      const target = await savePath({
        defaultPath: `${baseName}.${extension}`,
        filters: [{ name: language, extensions: [extension] }],
      });
      if (!target) return;
      await apiExportWriteFile(target, snippet);
      toast.success(t("apiClient.transfer.export.success", { name: target }));
    } catch (error) {
      console.error("Failed to save the code snippet:", error);
      setErrorKey(errorKeyOf(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden">
        <DialogHeader>
          <DialogTitle>{t("apiClient.transfer.codegen.title")}</DialogTitle>
          <DialogDescription>{t("apiClient.transfer.codegen.description")}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 space-y-3 overflow-y-auto pr-1">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="api-codegen-language" className="text-xs font-medium">
              {t("apiClient.transfer.codegen.languageLabel")}
            </Label>
            <Select value={language} onValueChange={setLanguage} disabled={!request || busy}>
              <SelectTrigger id="api-codegen-language" size="sm" className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {codegenLanguageOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {request ? (
            <pre
              className="border-border bg-muted/40 max-h-[50vh] overflow-auto rounded-lg border p-3 font-mono text-xs leading-relaxed whitespace-pre"
              aria-label={t("apiClient.transfer.codegen.languageLabel")}
            >
              {snippet}
            </pre>
          ) : (
            <div className="text-muted-foreground flex items-center justify-center gap-2 py-10 text-xs">
              <Code2 className="size-4" />
              {t("apiClient.transfer.codegen.noRequest")}
            </div>
          )}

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
          <Button
            variant="outline"
            onClick={() => void copySnippet()}
            disabled={!request || !snippet || busy}
          >
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
            {t("apiClient.transfer.codegen.copy")}
          </Button>
          <Button onClick={() => void saveSnippet()} disabled={!request || !snippet || busy}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Code2 className="size-3.5" />}
            {t("apiClient.transfer.codegen.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default CodegenDialog;
