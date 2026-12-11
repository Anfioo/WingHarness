import { cn } from "@/lib/utils";
import type { AppId } from "@/commands/services/ccs/types";
import antigravityIcon from "@/assets/app-icons/antigravity.svg";
import hermesIcon from "@/assets/app-icons/hermes.png";
import zcodeIcon from "@/assets/app-icons/zcode.png";
import { APP_ICON_SVG } from "./app-icon-svg";

/**
 * The upstream icon-set name for each app.
 *
 * Matches cc-switch's `APP_ICON_NAME`: Codex uses the OpenAI mark, Grok Build
 * uses grok and MiniMax Code uses minimax — the icon follows the model vendor,
 * not the CLI's own name. DeepSeek Harness uses DeepSeek, and Copilot CLI uses
 * the GitHub Copilot mark.
 */
const APP_ICON_NAME: Record<AppId, string> = {
  claude: "claude",
  "claude-desktop": "claude",
  codex: "openai",
  gemini: "gemini",
  grokbuild: "grok",
  opencode: "opencode",
  openclaw: "openclaw",
  hermes: "hermes",
  pi: "pi",
  mcode: "minimax",
  kimi: "kimi",
  dsh: "deepseek",
  agy: "antigravity",
  omp: "omp",
  copilot: "githubcopilot",
  workbuddy: "workbuddy",
  codebuddy: "codebuddy",
  zcode: "zcode",
  qoder: "qoder",
};

/// Apps whose upstream asset is raster or a standalone SVG file.
const APP_ICON_RASTER: Partial<Record<AppId, string>> = {
  hermes: hermesIcon,
  agy: antigravityIcon,
  zcode: zcodeIcon,
};

/** Fallback edge length when no size class is given, matching the sidebar icons. */
const FALLBACK_SIZE = "size-4";

/**
 * App brand icon (Claude Code / Codex / Gemini CLI …).
 *
 * Assets and colors come from cc-switch: SVG strings are injected as-is, so
 * `currentColor` follows the surrounding text while brand colors stay fixed.
 * The inline SVG's own `width/height="1em"` is overridden by the class, so the
 * size is decided by `className`.
 *
 * Decorative: the adjacent label supplies the name, so the icon is hidden from
 * assistive technology.
 */
export function AppGlyph({ app, className }: { app: AppId; className?: string }) {
  const raster = APP_ICON_RASTER[app];
  if (raster) {
    return (
      <img
        src={raster}
        alt=""
        aria-hidden="true"
        draggable={false}
        className={cn("shrink-0 object-contain", FALLBACK_SIZE, className)}
      />
    );
  }

  const svg = APP_ICON_SVG[APP_ICON_NAME[app]];
  if (!svg) return null;

  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center [&>svg]:size-full",
        FALLBACK_SIZE,
        className
      )}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
