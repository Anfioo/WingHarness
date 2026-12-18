import { AlertCircle } from "lucide-react";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useModelFetch } from "../use-model-fetch";
import {
  ModelField,
  NameField,
  NotesField,
  RawJsonEditor,
  SecretField,
  TextField,
  WebsiteField,
} from "./kit";
import type { AppFormProps } from "./types";

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/// Writes one env key: a non-empty value sets it, an empty one removes it.
function withEnvKey(
  config: Record<string, unknown>,
  key: string,
  value: string
): Record<string, unknown> {
  const env = { ...record(config.env) };
  if (value) {
    env[key] = value;
  } else {
    delete env[key];
  }
  const next = { ...config };
  if (Object.keys(env).length > 0) {
    next.env = env;
  } else {
    delete next.env;
  }
  return next;
}

/// Claude Desktop only accepts Claude model names in a direct profile.
function isClaudeModel(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized.startsWith("claude-") || normalized.startsWith("anthropic/claude-");
}

/// Claude Desktop direct-connection form.
///
/// The saved shape is `{ env: { ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN,
/// ANTHROPIC_MODEL? } }`; the backend turns it into the configLibrary profile.
/// Gateway routing, model remapping and official accounts are out of scope.
export function ClaudeDesktopForm(props: AppFormProps) {
  const { t } = useAppTranslation();
  const { config, onConfigChange } = props;
  const env = record(config.env);
  const model = str(env.ANTHROPIC_MODEL);
  const modelInvalid = model.trim() !== "" && !isClaudeModel(model);
  const {
    models: fetchedModels,
    loading: modelsLoading,
    error: modelsError,
    empty: modelsEmpty,
    fetch: fetchModels,
  } = useModelFetch(
    "claude-desktop",
    () => ({
      id: "temp",
      name: props.name || "temp",
      settingsConfig: config,
    }),
    `${str(env.ANTHROPIC_BASE_URL)}|${str(env.ANTHROPIC_AUTH_TOKEN)}`
  );

  const setEnv = (key: string, value: string) => onConfigChange(withEnvKey(config, key, value));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 @md:grid-cols-2">
        <NameField
          value={props.name}
          onChange={props.onNameChange}
          placeholder={t("cc-switch.form.namePlaceholder")}
        />
        <NotesField
          value={props.notes}
          onChange={props.onNotesChange}
          placeholder={t("cc-switch.form.notesPlaceholder")}
        />
      </div>

      <WebsiteField
        value={props.websiteUrl}
        onChange={props.onWebsiteUrlChange}
        placeholder={t("cc-switch.form.websitePlaceholder")}
      />

      <div className="border-border bg-muted/40 text-muted-foreground rounded-md border px-3 py-2.5 text-xs">
        {t(
          "cc-switch.form.claudeDesktopDirectHint",
          "Only direct Anthropic-compatible upstreams are supported. Gateway routing, model remapping and official accounts are not handled here."
        )}
      </div>

      <TextField
        label={t("cc-switch.form.baseUrl")}
        value={str(env.ANTHROPIC_BASE_URL)}
        onChange={(value) => setEnv("ANTHROPIC_BASE_URL", value)}
        placeholder="https://api.anthropic.com"
        hint={t(
          "cc-switch.form.claudeDesktopBaseUrlHint",
          "Required. Written to ANTHROPIC_BASE_URL in the Desktop profile."
        )}
        error={
          str(env.ANTHROPIC_BASE_URL).trim() === "" ? t("cc-switch.form.requiredField") : undefined
        }
      />

      <SecretField
        value={str(env.ANTHROPIC_AUTH_TOKEN)}
        onChange={(value) => setEnv("ANTHROPIC_AUTH_TOKEN", value)}
        placeholder="•••••••"
        hint={t(
          "cc-switch.form.claudeDesktopTokenHint",
          "Required. Written to ANTHROPIC_AUTH_TOKEN in the Desktop profile."
        )}
        error={
          str(env.ANTHROPIC_AUTH_TOKEN).trim() === ""
            ? t("cc-switch.form.requiredField")
            : undefined
        }
      />

      <div className="space-y-1.5">
        <p className="text-sm font-medium">{t("cc-switch.form.defaultModel")}</p>
        <ModelField
          value={model}
          onChange={(value) => setEnv("ANTHROPIC_MODEL", value)}
          placeholder="claude-sonnet-4-5"
          label={t("cc-switch.form.defaultModel")}
          models={fetchedModels}
          loading={modelsLoading}
          error={modelsError}
          empty={modelsEmpty}
          invalid={modelInvalid}
          describedBy={modelInvalid ? "ccs-claude-desktop-model-error" : undefined}
          onFetch={fetchModels}
        />
        <p className="text-muted-foreground text-xs">
          {t(
            "cc-switch.form.claudeDesktopModelHint",
            "Optional. Leave blank to let Claude Desktop discover models."
          )}
        </p>
        {modelInvalid && (
          <p
            id="ccs-claude-desktop-model-error"
            className="text-foreground flex items-start gap-1.5 text-xs"
          >
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">
              {t(
                "cc-switch.form.claudeDesktopModelInvalid",
                "Claude Desktop only accepts claude-* or anthropic/claude-* model names."
              )}
            </span>
          </p>
        )}
      </div>

      <RawJsonEditor
        value={config}
        onChange={onConfigChange}
        onValidityChange={props.onConfigValidityChange}
        hint={t(
          "cc-switch.form.claudeDesktopRawHint",
          "The whole provider node. Only the env keys above are used by the direct profile."
        )}
      />
    </div>
  );
}
