import { useEffect, useRef, useState } from "react";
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
} from "@/components/ui/dialog";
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
  // Editor view (displayed/edited) and baseline (delta calculation), computed by the backend.
  const baselineRef = useRef<unknown>(null);
  const isEditorApp = EDITOR_APPS.includes(app);

  // Opening with an editor app loads the live config with the provider applied on
  // top; saving then stores only the delta.
  useEffect(() => {
    if (!open || !isEditorApp) return;
    let cancelled = false;
    ccsEditorBase(app, editing?.settingsConfig ? editing : undefined)
      .then((res) => {
        if (cancelled) return;
        if (res?.view == null) return;
        baselineRef.current = res.baseline ?? null;
        setConfig(res.view as Record<string, unknown>);
      })
      .catch(() => {
        // Live config unreadable: keep the saved config.
      });
    return () => {
      cancelled = true;
    };
  }, [open, app, editing, isEditorApp]);

  const needsCodebuddyModelId = app === "codebuddy" && !editing;
  // Claude Desktop rejects a profile without both values, so it is checked here
  // because the frozen `AppFormProps` has no validity channel.
  const claudeDesktopEnv = (config.env ?? {}) as Record<string, unknown>;
  const claudeDesktopIncomplete =
    app === "claude-desktop" &&
    (!nonEmpty(claudeDesktopEnv.ANTHROPIC_BASE_URL) ||
      !nonEmpty(claudeDesktopEnv.ANTHROPIC_AUTH_TOKEN));
  const canSave =
    name.trim().length > 0 &&
    !claudeDesktopIncomplete &&
    (!needsCodebuddyModelId || codebuddyModelId.trim().length > 0);

  const handleSave = async () => {
    let settingsConfig: Record<string, unknown> = config;
    try {
      if (isEditorApp && baselineRef.current !== null) {
        settingsConfig = (await ccsEditorDelta(app, config, baselineRef.current)) as Record<
          string,
          unknown
        >;
      }
    } catch {
      // Fall back to saving the whole config when delta calculation fails.
    }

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

    setSaving(true);
    try {
      if (editing) {
        await ccsUpdateProvider(app, editing.id, provider);
        toast.success(t("cc-switch.provider.updated"));
      } else {
        await ccsAddProvider(app, provider);
        toast.success(t("cc-switch.provider.added"));
      }
      onSaved();
      onOpenChange(false);
    } catch (error) {
      toast.error(String(error));
    } finally {
      setSaving(false);
    }
  };

  const Form = FORM_COMPONENTS[app];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>
            {editing
              ? t("cc-switch.provider.dialogEditTitle")
              : t("cc-switch.provider.dialogAddTitle")}
          </DialogTitle>
          <DialogDescription>
            {t("cc-switch.provider.dialogDescription", { app: APP_DISPLAY[app].name })}
          </DialogDescription>
        </DialogHeader>

        {needsCodebuddyModelId && (
          <div className="space-y-1.5 sm:max-w-sm">
            <Label htmlFor="ccs-codebuddy-model-id">
              {t("cc-switch.provider.codebuddyModelId")}
            </Label>
            <Input
              id="ccs-codebuddy-model-id"
              value={codebuddyModelId}
              onChange={(e) => setCodebuddyModelId(e.target.value)}
              placeholder="deepseek-chat"
              autoComplete="off"
            />
            <p className="text-muted-foreground text-xs">
              {t("cc-switch.provider.codebuddyModelIdHint")}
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
        />

        <DialogFooter>
          {claudeDesktopIncomplete && (
            <p className="text-destructive mr-auto text-sm">
              {t("cc-switch.provider.claudeDesktopIncomplete")}
            </p>
          )}
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t("cc-switch.provider.cancel")}
          </Button>
          <Button onClick={handleSave} disabled={!canSave || saving}>
            {editing ? t("cc-switch.provider.save") : t("cc-switch.provider.add")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
