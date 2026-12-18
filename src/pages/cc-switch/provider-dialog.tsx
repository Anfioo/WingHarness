import { useEffect, useRef, useState } from "react";
import { AlertCircle, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { ccsAddProvider, ccsUpdateProvider, ccsEditorBase, ccsEditorDelta } from "@/commands";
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
import { Label } from "@/components/ui/label";
import type { AppId, Provider } from "@/commands/services/ccs/types";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { APP_DISPLAY } from "./app-meta";
import { FORM_COMPONENTS } from "./forms";

interface ProviderDialogProps {
  app: AppId;
  editing: Provider | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}

/// Claude / Codex keep the editor view + delta flow; every other app saves the
/// form's `settings_config` directly.
const EDITOR_APPS: readonly AppId[] = ["claude", "codex"];

function newProviderId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `p-${Date.now()}`;
}

function nonEmpty(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export function ProviderDialog({ app, editing, open, onOpenChange, onSaved }: ProviderDialogProps) {
  const { t } = useAppTranslation();
  const [name, setName] = useState(editing?.name ?? "");
  const [notes, setNotes] = useState(editing?.notes ?? "");
  const [websiteUrl, setWebsiteUrl] = useState(editing?.websiteUrl ?? "");
  const [config, setConfig] = useState<Record<string, unknown>>(
    () => (editing?.settingsConfig ?? {}) as Record<string, unknown>
  );
  const [apiKeyField, setApiKeyField] = useState(
    editing?.meta?.apiKeyField ?? "ANTHROPIC_AUTH_TOKEN"
  );
  // A CodeBuddy provider id is the models.json entry id, which CodeBuddy uses
  // as the model name, so it is chosen up front instead of generated.
  const [codebuddyModelId, setCodebuddyModelId] = useState(editing?.id ?? "");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deltaFallback, setDeltaFallback] = useState(false);
  const [configValid, setConfigValid] = useState(true);
  const [editorPhase, setEditorPhase] = useState<"loading" | "ready" | "failed">(() =>
    EDITOR_APPS.includes(app) ? "loading" : "ready"
  );
  const [editorError, setEditorError] = useState<string | null>(null);
  const [editorAttempt, setEditorAttempt] = useState(0);
  // Editor view (displayed/edited) and baseline (delta calculation), computed by the backend.
  const baselineRef = useRef<unknown>(null);
  const isEditorApp = EDITOR_APPS.includes(app);

  // Opening with an editor app loads the live config with the provider applied on
  // top; saving then stores only the delta.
  useEffect(() => {
    if (!open || !isEditorApp) return;
    let cancelled = false;
    setEditorPhase("loading");
    setEditorError(null);
    setSaveError(null);
    setDeltaFallback(false);
    ccsEditorBase(app, editing?.settingsConfig ? editing : undefined)
      .then((res) => {
        if (cancelled) return;
        baselineRef.current = res?.baseline ?? null;
        if (res?.view != null) setConfig(res.view as Record<string, unknown>);
        setEditorPhase("ready");
      })
      .catch((error) => {
        if (cancelled) return;
        setEditorError(String(error));
        setEditorPhase("failed");
      });
    return () => {
      cancelled = true;
    };
  }, [open, app, editing, isEditorApp, editorAttempt]);

  const retryEditorBase = () => {
    if (saving || savingRef.current) return;
    setEditorAttempt((attempt) => attempt + 1);
  };

  const continueWithSavedConfig = () => {
    baselineRef.current = null;
    setConfig((editing?.settingsConfig ?? {}) as Record<string, unknown>);
    setEditorError(null);
    setEditorPhase("ready");
  };

  const needsCodebuddyModelId = app === "codebuddy" && !editing;
  // Claude Desktop rejects a profile without both values.
  const claudeDesktopEnv = (config.env ?? {}) as Record<string, unknown>;
  const claudeDesktopIncomplete =
    app === "claude-desktop" &&
    (!nonEmpty(claudeDesktopEnv.ANTHROPIC_BASE_URL) ||
      !nonEmpty(claudeDesktopEnv.ANTHROPIC_AUTH_TOKEN));
  const editorPending = isEditorApp && editorPhase !== "ready";
  const canSave =
    name.trim().length > 0 &&
    !claudeDesktopIncomplete &&
    (!needsCodebuddyModelId || codebuddyModelId.trim().length > 0) &&
    configValid &&
    !editorPending &&
    !deltaFallback;

  const persist = async (settingsConfig: Record<string, unknown>) => {
    const provider: Provider = {
      id: editing?.id ?? (needsCodebuddyModelId ? codebuddyModelId.trim() : newProviderId()),
      name: name.trim(),
      settingsConfig,
      websiteUrl: websiteUrl.trim() || undefined,
      category: editing?.category,
      createdAt: editing?.createdAt ?? Date.now(),
      notes: notes.trim() || undefined,
      meta: app === "claude" ? { ...editing?.meta, apiKeyField } : editing?.meta,
      icon: editing?.icon,
      iconColor: editing?.iconColor,
    };
    if (editing) {
      await ccsUpdateProvider(app, editing.id, provider);
      toast.success(t("cc-switch.provider.updated"));
    } else {
      await ccsAddProvider(app, provider);
      toast.success(t("cc-switch.provider.added"));
    }
    onSaved();
    onOpenChange(false);
  };

  const handleSave = async () => {
    if (savingRef.current || !canSave) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      let settingsConfig: Record<string, unknown> = config;
      if (isEditorApp && baselineRef.current !== null) {
        try {
          settingsConfig = (await ccsEditorDelta(app, config, baselineRef.current)) as Record<
            string,
            unknown
          >;
        } catch (deltaError) {
          // Never silently switch to a full-config save: state the scope and
          // let the user choose or go back to editing.
          setDeltaFallback(true);
          setSaveError(String(deltaError));
          return;
        }
      }
      await persist(settingsConfig);
    } catch (error) {
      setSaveError(String(error));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleSaveFull = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      await persist(config);
    } catch (error) {
      setSaveError(String(error));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleOpenChange = (next: boolean) => {
    if (!next && (saving || savingRef.current)) return;
    onOpenChange(next);
  };

  const Form = FORM_COMPONENTS[app];

  const configSlot = editorPending ? (
    <div
      role={editorPhase === "loading" ? "status" : "alert"}
      className="border-border rounded-lg border p-4"
    >
      {editorPhase === "loading" ? (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
          {t("cc-switch.form.editorLoading")}
        </p>
      ) : (
        <div className="space-y-3">
          <p className="text-foreground flex items-start gap-2 text-sm">
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">
              {t("cc-switch.form.editorLoadFailed")} {editorError}
            </span>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={retryEditorBase}>
              <RefreshCw className="size-3.5" aria-hidden="true" />
              {t("cc-switch.provider.retry")}
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={continueWithSavedConfig}>
              {t("cc-switch.form.editorContinueSaved")}
            </Button>
          </div>
        </div>
      )}
    </div>
  ) : undefined;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="short:gap-3 flex max-h-[85vh] flex-col gap-4 overflow-hidden sm:max-w-4xl">
        <DialogHeader className="shrink-0 pr-8">
          <DialogTitle>
            {editing
              ? t("cc-switch.provider.dialogEditTitle")
              : t("cc-switch.provider.dialogAddTitle")}
          </DialogTitle>
          <DialogDescription>
            {t("cc-switch.provider.dialogDescription", { app: APP_DISPLAY[app].name })}
          </DialogDescription>
        </DialogHeader>

        {/* A fieldset cannot scroll its overflow in the WebView; a plain div keeps
            the form reachable while saving stays blocked through `inert`. */}
        <div
          inert={saving || deltaFallback}
          aria-busy={saving || undefined}
          aria-disabled={saving || deltaFallback || undefined}
          className="@container min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto"
        >
          {needsCodebuddyModelId && (
            <div className="min-w-0 space-y-1.5 sm:max-w-sm">
              <Label htmlFor="ccs-codebuddy-model-id">
                {t("cc-switch.provider.codebuddyModelId")}
              </Label>
              <Input
                id="ccs-codebuddy-model-id"
                value={codebuddyModelId}
                onChange={(e) => setCodebuddyModelId(e.target.value)}
                placeholder="deepseek-chat"
                autoComplete="off"
                aria-required="true"
                aria-invalid={codebuddyModelId.trim().length === 0 ? true : undefined}
                aria-describedby="ccs-codebuddy-model-id-hint ccs-codebuddy-model-id-required"
              />
              <p id="ccs-codebuddy-model-id-hint" className="text-muted-foreground text-xs">
                {t("cc-switch.provider.codebuddyModelIdHint")}
              </p>
              <p
                id="ccs-codebuddy-model-id-required"
                className="text-foreground flex items-start gap-1.5 text-xs"
              >
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">
                  {t("cc-switch.form.codebuddyModelIdRequired")}
                </span>
              </p>
            </div>
          )}

          <Form
            app={app}
            config={config}
            onConfigChange={setConfig}
            name={name}
            onNameChange={setName}
            notes={notes}
            onNotesChange={setNotes}
            websiteUrl={websiteUrl}
            onWebsiteUrlChange={setWebsiteUrl}
            apiKeyField={apiKeyField}
            onApiKeyFieldChange={setApiKeyField}
            configSlot={configSlot}
            onConfigValidityChange={setConfigValid}
          />
        </div>

        {deltaFallback && (
          <div
            role="alert"
            className="border-border text-foreground flex shrink-0 flex-col gap-2 rounded-lg border p-3 text-sm"
          >
            <p className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">
                {t("cc-switch.form.deltaFallback")} {saveError}
              </span>
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                onClick={() => void handleSaveFull()}
                disabled={saving}
              >
                {saving && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                {t("cc-switch.form.saveFullConfig")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setDeltaFallback(false);
                  setSaveError(null);
                }}
                disabled={saving}
              >
                {t("cc-switch.form.backToEdit")}
              </Button>
            </div>
          </div>
        )}

        <DialogFooter className="shrink-0">
          {saveError && !deltaFallback && (
            <p
              role="alert"
              className="text-foreground mr-auto flex min-w-0 items-start gap-1.5 self-center text-xs"
            >
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">
                {t("cc-switch.form.saveFailed")} {saveError}
              </span>
            </p>
          )}
          <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={saving}>
            {t("cc-switch.provider.cancel")}
          </Button>
          <Button onClick={() => void handleSave()} disabled={!canSave || saving}>
            {saving && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            {saving
              ? t("cc-switch.form.saving")
              : editing
                ? t("cc-switch.provider.save")
                : t("cc-switch.provider.add")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
