import type { ComponentType } from "react";
import type { AppId } from "@/commands/services/ccs/types";
import { AgyForm } from "./agy";
import { ClaudeForm } from "./claude";
import { ClaudeDesktopForm } from "./claude-desktop";
import { CodeBuddyForm } from "./codebuddy";
import { CodexForm } from "./codex";
import { CopilotForm } from "./copilot";
import { DshForm } from "./dsh";
import { GeminiForm } from "./gemini";
import { GrokForm } from "./grok";
import { HermesForm } from "./hermes";
import { KimiForm } from "./kimi";
import { McodeForm } from "./mcode";
import { OmpForm } from "./omp";
import { OpenClawForm } from "./openclaw";
import { OpenCodeForm } from "./opencode";
import { PiForm } from "./pi";
import { QoderForm } from "./qoder";
import { WorkBuddyForm } from "./workbuddy";
import { ZCodeForm } from "./zcode";
import type { AppFormProps } from "./types";

/// Per-app provider form registry. Every `AppId` must have an entry.
export const FORM_COMPONENTS: Record<AppId, ComponentType<AppFormProps>> = {
  claude: ClaudeForm,
  "claude-desktop": ClaudeDesktopForm,
  codex: CodexForm,
  gemini: GeminiForm,
  grokbuild: GrokForm,
  opencode: OpenCodeForm,
  openclaw: OpenClawForm,
  hermes: HermesForm,
  pi: PiForm,
  mcode: McodeForm,
  kimi: KimiForm,
  dsh: DshForm,
  agy: AgyForm,
  omp: OmpForm,
  copilot: CopilotForm,
  workbuddy: WorkBuddyForm,
  codebuddy: CodeBuddyForm,
  zcode: ZCodeForm,
  qoder: QoderForm,
};
