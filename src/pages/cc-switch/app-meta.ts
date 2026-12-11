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
}

/// Display metadata for every app, in official `AppType::ALL` order.
export const APP_DISPLAY: Record<AppId, AppDisplay> = {
  claude: {
    name: "Claude Code",
    color: "bg-orange-500/10 text-orange-500",
    description: "Anthropic official AI coding CLI",
  },
  "claude-desktop": {
    name: "Claude Desktop",
    color: "bg-amber-500/10 text-amber-600",
    description: "Claude Desktop direct-connection profiles",
  },
  codex: {
    name: "Codex",
    color: "bg-emerald-500/10 text-emerald-500",
    description: "OpenAI Codex CLI",
  },
  gemini: {
    name: "Gemini CLI",
    color: "bg-blue-500/10 text-blue-500",
    description: "Google Gemini AI coding CLI",
  },
  grokbuild: {
    name: "Grok Build",
    color: "bg-slate-500/10 text-slate-500",
    description: "xAI Grok Build CLI",
  },
  opencode: {
    name: "OpenCode",
    color: "bg-violet-500/10 text-violet-500",
    description: "Open-source AI coding tool",
  },
  openclaw: {
    name: "OpenClaw",
    color: "bg-amber-500/10 text-amber-500",
    description: "OpenClaw AI CLI",
  },
  hermes: {
    name: "Hermes",
    color: "bg-cyan-500/10 text-cyan-500",
    description: "Hermes AI CLI",
  },
  pi: {
    name: "Pi",
    color: "bg-pink-500/10 text-pink-500",
    description: "Pi AI CLI",
  },
  mcode: {
    name: "MiniMax Code",
    color: "bg-red-500/10 text-red-500",
    description: "MiniMax AI coding CLI",
  },
  kimi: {
    name: "Kimi Code",
    color: "bg-sky-500/10 text-sky-500",
    description: "Moonshot Kimi coding CLI",
  },
  dsh: {
    name: "DeepSeek Harness",
    color: "bg-indigo-500/10 text-indigo-500",
    description: "DeepSeek Harness CLI",
  },
  agy: {
    name: "Antigravity",
    color: "bg-purple-500/10 text-purple-500",
    description: "Google Antigravity CLI",
  },
  omp: {
    name: "Oh My Pi",
    color: "bg-fuchsia-500/10 text-fuchsia-500",
    description: "Oh My Pi CLI",
  },
  copilot: {
    name: "Copilot CLI",
    color: "bg-teal-500/10 text-teal-500",
    description: "GitHub Copilot CLI",
  },
  workbuddy: {
    name: "WorkBuddy",
    color: "bg-emerald-500/10 text-emerald-600",
    description: "WorkBuddy AI assistant",
  },
  codebuddy: {
    name: "CodeBuddy",
    color: "bg-blue-500/10 text-blue-600",
    description: "Tencent CodeBuddy",
  },
  zcode: {
    name: "ZCode",
    color: "bg-zinc-500/10 text-zinc-500",
    description: "Z.ai ZCode",
  },
  qoder: {
    name: "Qoder CLI",
    color: "bg-green-500/10 text-green-600",
    description: "Qoder CLI",
  },
};

/// Every app id, in display order.
export const ALL_APP_IDS = Object.keys(APP_DISPLAY) as AppId[];
