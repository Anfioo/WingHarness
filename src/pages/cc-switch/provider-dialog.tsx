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

  const canSave = name.trim().length > 0;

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
      id: editing?.id ?? newProviderId(),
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
