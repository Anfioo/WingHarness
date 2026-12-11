import type { AppId } from "@/commands/services/ccs/types";

/// Display metadata for an app.
///
/// Icons are not here: every app renders the upstream brand icon through
/// `<AppGlyph app={...} />`. Descriptions are English placeholders; the
/// `cc-switch` i18n namespace overrides them in F-track components.
export interface AppDisplay {
  /// Full product name.
  name: string;
  /// Theme color (Tailwind classes for the icon backdrop and tint).
  color: string;
  /// Short description; UI copy uses i18n instead.
  description: string;
  /// Whether the app keeps several providers side by side. Mirrors
  /// `AppMeta.additive` in `ccs/app_type.rs`.
  additive: boolean;
}

/// Display metadata for every app, in official `AppType::ALL` order.
export const APP_DISPLAY: Record<AppId, AppDisplay> = {
  claude: {
    name: "Claude Code",
    color: "bg-orange-500/10 text-orange-500",
    description: "Anthropic official AI coding CLI",
    additive: false,
  },
  "claude-desktop": {
    name: "Claude Desktop",
    color: "bg-amber-500/10 text-amber-600",
    description: "Claude Desktop direct-connection profiles",
    additive: false,
  },
  codex: {
    name: "Codex",
    color: "bg-emerald-500/10 text-emerald-500",
    description: "OpenAI Codex CLI",
    additive: false,
  },
  gemini: {
    name: "Gemini CLI",
    color: "bg-blue-500/10 text-blue-500",
    description: "Google Gemini AI coding CLI",
    additive: false,
  },
  grokbuild: {
    name: "Grok Build",
    color: "bg-slate-500/10 text-slate-500",
    description: "xAI Grok Build CLI",
    additive: false,
  },
  opencode: {
    name: "OpenCode",
    color: "bg-violet-500/10 text-violet-500",
    description: "Open-source AI coding tool",
    additive: true,
  },
  openclaw: {
    name: "OpenClaw",
    color: "bg-amber-500/10 text-amber-500",
    description: "OpenClaw AI CLI",
    additive: true,
  },
  hermes: {
    name: "Hermes",
    color: "bg-cyan-500/10 text-cyan-500",
    description: "Hermes AI CLI",
    additive: true,
  },
  pi: {
    name: "Pi",
    color: "bg-pink-500/10 text-pink-500",
    description: "Pi AI CLI",
    additive: true,
  },
  mcode: {
    name: "MiniMax Code",
    color: "bg-red-500/10 text-red-500",
    description: "MiniMax AI coding CLI",
    additive: true,
  },
  kimi: {
    name: "Kimi Code",
    color: "bg-sky-500/10 text-sky-500",
    description: "Moonshot Kimi coding CLI",
    additive: true,
  },
  dsh: {
    name: "DeepSeek Harness",
    color: "bg-indigo-500/10 text-indigo-500",
    description: "DeepSeek Harness CLI",
    additive: true,
  },
  agy: {
    name: "Antigravity",
    color: "bg-purple-500/10 text-purple-500",
    description: "Google Antigravity CLI",
    additive: false,
  },
  omp: {
    name: "Oh My Pi",
    color: "bg-fuchsia-500/10 text-fuchsia-500",
    description: "Oh My Pi CLI",
    additive: true,
  },
  copilot: {
    name: "Copilot CLI",
    color: "bg-teal-500/10 text-teal-500",
    description: "GitHub Copilot CLI",
    additive: true,
  },
  workbuddy: {
    name: "WorkBuddy",
    color: "bg-emerald-500/10 text-emerald-600",
    description: "WorkBuddy AI assistant",
    additive: true,
  },
  codebuddy: {
    name: "CodeBuddy",
    color: "bg-blue-500/10 text-blue-600",
    description: "Tencent CodeBuddy",
    additive: true,
  },
  zcode: {
    name: "ZCode",
    color: "bg-zinc-500/10 text-zinc-500",
    description: "Z.ai ZCode",
    additive: true,
  },
  qoder: {
    name: "Qoder CLI",
    color: "bg-green-500/10 text-green-600",
    description: "Qoder CLI",
    additive: true,
  },
};

/// Every app id, in display order.
export const ALL_APP_IDS = Object.keys(APP_DISPLAY) as AppId[];
