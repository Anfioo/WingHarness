import { useAppTranslation } from "@/hooks/use-app-translation";
import { useModelFetch } from "../use-model-fetch";
import {
  ModelField,
  NameField,
  NotesField,
  RawJsonEditor,
  SecretField,
  SelectField,
  TextField,
  WebsiteField,
} from "./kit";
import type { AppFormProps } from "./types";

/// Env keys that belong to a provider and follow a switch.
/// Only the three per-provider toggles are kept; global switches are out of scope.
const QUICK_TOGGLES = [
  {
    key: "ENABLE_TOOL_SEARCH",
    on: "true",
    labelKey: "form.toolSearch",
    helpKey: "form.toolSearchHelp",
  },
  {
    key: "CLAUDE_CODE_DISABLE_ARTIFACT",
    on: "1",
    labelKey: "form.disableArtifact",
    helpKey: "form.disableArtifactHelp",
  },
  {
    key: "CLAUDE_CODE_AUTO_MODE_SERVER",
    on: "0",
    labelKey: "form.autoMode",
    helpKey: "form.autoModeHelp",
  },
] as const;

const AUTH_FIELDS = [
  { value: "ANTHROPIC_AUTH_TOKEN", labelKey: "form.authTokenDefault" },
  { value: "ANTHROPIC_API_KEY", labelKey: "form.authApiKey" },
] as const;

/// Model role → env key. Empty means the role keeps its default model.
const MODEL_ROLES = [
  { key: "ANTHROPIC_MODEL", labelKey: "form.rolePrimary", placeholder: "claude-sonnet-4" },
  {
    key: "ANTHROPIC_DEFAULT_SONNET_MODEL",
    labelKey: "form.roleSonnet",
    placeholder: "claude-sonnet-4",
  },
  { key: "ANTHROPIC_DEFAULT_OPUS_MODEL", labelKey: "form.roleOpus", placeholder: "claude-opus-4" },
  {
    key: "ANTHROPIC_DEFAULT_HAIKU_MODEL",
    labelKey: "form.roleHaiku",
    placeholder: "claude-haiku-4",
  },
] as const;

function env(config: Record<string, unknown>): Record<string, unknown> {
  const e = config.env;
  return e && typeof e === "object" && !Array.isArray(e) ? (e as Record<string, unknown>) : {};
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/// Writes an env key: a non-empty value sets it, an empty one removes it.
function withEnvKey(
  config: Record<string, unknown>,
  key: string,
  value: string
): Record<string, unknown> {
  const next = { ...env(config) };
  if (value) {
    next[key] = value;
  } else {
    delete next[key];
  }
  const out = { ...config };
  if (Object.keys(next).length === 0) {
    delete out.env;
  } else {
    out.env = next;
  }
  return out;
}

function toggleOn(config: Record<string, unknown>, key: string, on: string): boolean {
  const v = env(config)[key];
  return v === on || v === Number(on);
}

/// Claude Code provider form.
export function ClaudeForm(props: AppFormProps) {
  const { t } = useAppTranslation();
  const { config, onConfigChange } = props;
  const e = env(config);

  const authKey = props.apiKeyField || "ANTHROPIC_AUTH_TOKEN";
  const apiKey =
    str(e[authKey]) ||
    str(e[authKey === "ANTHROPIC_AUTH_TOKEN" ? "ANTHROPIC_API_KEY" : "ANTHROPIC_AUTH_TOKEN"]);

  const setEnv = (key: string, value: string) => onConfigChange(withEnvKey(config, key, value));
  const toggleConfig = (key: string, on: string, checked: boolean) =>
    onConfigChange(withEnvKey(config, key, checked ? on : ""));

  // Moving the credential to the other field deletes the previous key so the two
  // never hold separate values.
  const changeAuthField = (next: string) => {
    if (next === authKey) return;
    const value = str(e[authKey]) || str(e[next]);
    const nextEnv = { ...e };
    delete nextEnv[authKey];
    if (value) nextEnv[next] = value;
    const out = { ...config };
    if (Object.keys(nextEnv).length === 0) delete out.env;
    else out.env = nextEnv;
    onConfigChange(out);
    props.onApiKeyFieldChange?.(next);
  };

  const {
    models,
    loading: modelsLoading,
    error: modelsError,
    empty: modelsEmpty,
    fetch: fetchModels,
  } = useModelFetch(
    "claude",
    () => ({
      id: "temp",
      name: props.name || "temp",
      settingsConfig: config,
    }),
    `${str(e.ANTHROPIC_BASE_URL)}|${apiKey}|${authKey}`
  );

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

      {props.configSlot ?? (
        <>
          <SecretField
            value={apiKey}
            onChange={(value) => setEnv(authKey, value)}
            placeholder="•••••••"
          />

          <TextField
            label={t("cc-switch.form.baseUrl")}
            value={str(e.ANTHROPIC_BASE_URL)}
            onChange={(value) => setEnv("ANTHROPIC_BASE_URL", value)}
            placeholder="https://..."
            hint={t("cc-switch.form.baseUrlHint")}
          />

          <SelectField
            label={t("cc-switch.form.authField")}
            value={authKey}
            onChange={changeAuthField}
            options={AUTH_FIELDS.map((opt) => ({
              value: opt.value,
              label: t(`cc-switch.${opt.labelKey}`),
            }))}
            hint={t("cc-switch.form.authFieldHint")}
          />

          <div className="space-y-2">
            <p className="text-sm font-medium">{t("cc-switch.form.modelRoles")}</p>
            <p className="text-muted-foreground text-xs">{t("cc-switch.form.modelRolesHint")}</p>
            <div className="space-y-2">
              {MODEL_ROLES.map((role, index) => (
                <div
                  key={role.key}
                  className="grid grid-cols-1 gap-1.5 @md:grid-cols-[6rem_minmax(0,1fr)] @md:items-center @md:gap-2"
                >
                  <span className="text-muted-foreground text-sm">
                    {t(`cc-switch.${role.labelKey}`)}
                  </span>
                  <ModelField
                    value={str(e[role.key])}
                    onChange={(value) => setEnv(role.key, value)}
                    placeholder={role.placeholder}
                    label={t(`cc-switch.${role.labelKey}`)}
                    models={models}
                    loading={modelsLoading}
                    error={index === 0 ? modelsError : undefined}
                    empty={index === 0 ? modelsEmpty : undefined}
                    onFetch={index === 0 ? fetchModels : undefined}
                  />
                </div>
              ))}
            </div>
          </div>

          <RawJsonEditor
            value={config}
            onChange={onConfigChange}
            onValidityChange={props.onConfigValidityChange}
            hint={t("cc-switch.form.claudeRawHint")}
          >
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pb-1">
              {QUICK_TOGGLES.map((toggle) => (
                <label
                  key={toggle.key}
                  className="inline-flex items-center gap-2 text-sm"
                  title={t(`cc-switch.${toggle.helpKey}`)}
                >
                  <input
                    type="checkbox"
                    checked={toggleOn(config, toggle.key, toggle.on)}
                    onChange={(e) => toggleConfig(toggle.key, toggle.on, e.target.checked)}
                    className="accent-primary size-4"
                  />
                  {t(`cc-switch.${toggle.labelKey}`)}
                </label>
              ))}
            </div>
          </RawJsonEditor>
        </>
      )}
    </div>
  );
}
