import type { AppId } from "@/commands/services/ccs/types";

/// Frozen props every per-app provider form receives.
///
/// `config` is the single source of truth: forms read and write the app's saved
/// `settings_config` through `onConfigChange`.
export interface AppFormProps {
  app: AppId;
  config: Record<string, unknown>;
  onConfigChange: (next: Record<string, unknown>) => void;
  name: string;
  onNameChange: (value: string) => void;
  notes: string;
  onNotesChange: (value: string) => void;
  websiteUrl: string;
  onWebsiteUrlChange: (value: string) => void;
  apiKeyField?: string;
  onApiKeyFieldChange?: (value: string) => void;
}
