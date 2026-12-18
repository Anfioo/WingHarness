// Shared display atoms for the AI config sync page: kind, state, scan status,
// decision and file-change badges, agent labels and truncating paths.
//
// Every tab renders the same vocabulary through these components, so a state
// keeps one colour and one shape across the asset workspace, the install
// dialog, the decision tab and the installed list.

import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  Check,
  Copy,
  Plug,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import antigravityDarkIcon from "@/assets/agent-sync/antigravity-dark.svg";
import antigravityIcon from "@/assets/agent-sync/antigravity.svg";
import claudeCodeIcon from "@/assets/agent-sync/claude-code.svg";
import clineDarkIcon from "@/assets/agent-sync/cline-dark.svg";
import clineIcon from "@/assets/agent-sync/cline.svg";
import codexIcon from "@/assets/agent-sync/codex.svg";
import copilotDarkIcon from "@/assets/agent-sync/copilot-dark.svg";
import copilotIcon from "@/assets/agent-sync/copilot.svg";
import cursorDarkIcon from "@/assets/agent-sync/cursor-dark.svg";
import cursorIcon from "@/assets/agent-sync/cursor.svg";
import geminiIcon from "@/assets/agent-sync/gemini.svg";
import openCodeDarkIcon from "@/assets/agent-sync/opencode-dark.svg";
import openCodeIcon from "@/assets/agent-sync/opencode.svg";
import windsurfDarkIcon from "@/assets/agent-sync/windsurf-dark.svg";
import windsurfIcon from "@/assets/agent-sync/windsurf.svg";
import type {
  AssetKind,
  AssetState,
  ScanDecision,
  ScanFileStatus,
  ScanIndexStatus,
} from "@/commands";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

export type Tone = "emerald" | "amber" | "sky" | "destructive" | "muted";

const TONE_DOT: Record<Tone, string> = {
  emerald: "bg-emerald-500",
  amber: "bg-amber-500",
  sky: "bg-sky-500",
  destructive: "bg-red-600 dark:bg-red-400",
  muted: "bg-muted-foreground",
};

const TONE_BADGE: Record<Tone, string> = {
  emerald: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  amber: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  sky: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-400",
  destructive: "border-destructive/30 bg-destructive/10 text-foreground",
  muted: "border-border bg-muted/40 text-muted-foreground",
};

export const KIND_ORDER: AssetKind[] = ["skill", "mcp", "agent"];

export const KIND_KEYS: Record<AssetKind, string> = {
  skill: "agent-sync.assets.kind.skill",
  mcp: "agent-sync.assets.kind.mcp",
  agent: "agent-sync.assets.kind.agent",
};

const KIND_ICONS: Record<AssetKind, LucideIcon> = {
  skill: Sparkles,
  mcp: Plug,
  agent: Bot,
};

const STATE_KEYS: Record<AssetState, string> = {
  ready: "agent-sync.assets.state.ready",
  pending: "agent-sync.assets.state.pending",
  deleted: "agent-sync.assets.state.deleted",
  local_changes: "agent-sync.assets.state.localChanges",
};

const STATE_TONES: Record<AssetState, Tone> = {
  ready: "emerald",
  pending: "amber",
  deleted: "destructive",
  local_changes: "sky",
};

const SCAN_STATUS_KEYS: Record<ScanIndexStatus, string> = {
  new: "agent-sync.scan.status.new",
  changed: "agent-sync.scan.status.changed",
  unchanged: "agent-sync.scan.status.unchanged",
  conflict: "agent-sync.scan.status.conflict",
  removed: "agent-sync.scan.status.removed",
};

const SCAN_STATUS_TONES: Record<ScanIndexStatus, Tone> = {
  new: "emerald",
  changed: "sky",
  conflict: "destructive",
  unchanged: "muted",
  removed: "amber",
};

export const DECISION_KEYS: Record<ScanDecision, string> = {
  pending: "agent-sync.decision.pending",
  imported: "agent-sync.decision.imported",
  ignore: "agent-sync.decision.ignored",
};

const DECISION_TONES: Record<ScanDecision, Tone> = {
  pending: "muted",
  imported: "emerald",
  ignore: "muted",
};

const CHANGE_KEYS: Record<ScanFileStatus, string> = {
  added: "agent-sync.decision.change.added",
  modified: "agent-sync.decision.change.modified",
  removed: "agent-sync.decision.change.removed",
  unchanged: "agent-sync.decision.change.unchanged",
};

const CHANGE_TONES: Record<ScanFileStatus, Tone> = {
  added: "emerald",
  modified: "sky",
  removed: "destructive",
  unchanged: "muted",
};

/** Keep the narrow layout's way back in reach, even with a long inspector heading. */
export function WorkspaceInspector({
  open,
  onBack,
  children,
}: {
  open: boolean;
  onBack: () => void;
  children: ReactNode;
}) {
  const { t } = useAppTranslation();
  const backRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open && backRef.current?.offsetHeight) {
      bodyRef.current?.scrollTo(0, 0);
      backRef.current.focus();
    }
  }, [open]);

  return (
    <section
      className={cn(
        "bg-card shadow-soft min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border lg:flex",
        open ? "flex" : "hidden"
      )}
    >
      <div className="shrink-0 border-b px-3 py-1 lg:hidden">
        <Button ref={backRef} variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft data-icon="inline-start" />
          {t("agent-sync.common.backToList")}
        </Button>
      </div>
      <div ref={bodyRef} className="relative min-h-0 flex-1 overflow-y-auto">
        {children}
      </div>
    </section>
  );
}

/** A small uppercase section label used inside the inspectors. */
export function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <h3 className="text-muted-foreground text-[11px] font-semibold tracking-wide uppercase">
      {children}
    </h3>
  );
}

/** A toggleable filter chip with an optional count. */
export function FilterChip({
  active,
  count,
  onClick,
  children,
}: {
  active: boolean;
  count?: number;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "focus-visible:outline-ring inline-flex min-h-6 items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2",
        active
          ? "border-primary/50 bg-primary/10 text-foreground shadow-[inset_0_-2px_0_0_var(--primary)]"
          : "border-border text-muted-foreground hover:bg-accent/40"
      )}
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full border",
          active ? "border-primary bg-primary" : "border-muted-foreground/50"
        )}
      />
      {children}
      {typeof count === "number" && (
        <span className="text-muted-foreground tabular-nums">{count}</span>
      )}
    </button>
  );
}

/** Display names for the agent ids the engine catalogs. */
export const AGENT_NAMES: Record<string, string> = {
  "claude-code": "Claude Code",
  cursor: "Cursor",
  windsurf: "Windsurf",
  copilot: "GitHub Copilot",
  codex: "Codex",
  opencode: "OpenCode",
  gemini: "Gemini CLI",
  antigravity: "Antigravity",
  cline: "Cline",
};

export const AGENT_IDS = Object.keys(AGENT_NAMES);

export function agentLabel(agent: string): string {
  return AGENT_NAMES[agent] ?? agent;
}

/** A one-line tone pill with a dot; the page's single state vocabulary. */
export function ToneBadge({
  tone,
  children,
  className,
}: {
  tone: Tone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex w-fit shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        TONE_BADGE[tone],
        className
      )}
    >
      <span className={cn("size-1.5 rounded-full", TONE_DOT[tone])} />
      {children}
    </span>
  );
}

export function StateBadge({ state, className }: { state: AssetState; className?: string }) {
  const { t } = useAppTranslation();
  return (
    <ToneBadge tone={STATE_TONES[state]} className={className}>
      {t(STATE_KEYS[state])}
    </ToneBadge>
  );
}

export function ScanStatusBadge({
  status,
  className,
}: {
  status: ScanIndexStatus;
  className?: string;
}) {
  const { t } = useAppTranslation();
  return (
    <ToneBadge tone={SCAN_STATUS_TONES[status]} className={className}>
      {t(SCAN_STATUS_KEYS[status])}
    </ToneBadge>
  );
}

export function DecisionBadge({
  decision,
  className,
}: {
  decision: ScanDecision;
  className?: string;
}) {
  const { t } = useAppTranslation();
  return (
    <ToneBadge tone={DECISION_TONES[decision]} className={className}>
      {t(DECISION_KEYS[decision])}
    </ToneBadge>
  );
}

export function ChangeBadge({ status, className }: { status: ScanFileStatus; className?: string }) {
  const { t } = useAppTranslation();
  if (status === "unchanged") {
    return (
      <span className={cn("text-muted-foreground text-xs", className)}>
        {t(CHANGE_KEYS[status])}
      </span>
    );
  }
  return (
    <ToneBadge tone={CHANGE_TONES[status]} className={className}>
      {t(CHANGE_KEYS[status])}
    </ToneBadge>
  );
}

export function KindIcon({ kind, className }: { kind: AssetKind; className?: string }) {
  const Icon = KIND_ICONS[kind];
  return (
    <span
      className={cn(
        "bg-muted text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-md",
        className
      )}
    >
      <Icon className="size-4" />
    </span>
  );
}

export function KindBadge({ kind, className }: { kind: AssetKind; className?: string }) {
  const { t } = useAppTranslation();
  const Icon = KIND_ICONS[kind];
  return (
    <span
      className={cn(
        "border-border bg-background text-muted-foreground inline-flex w-fit shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs font-medium",
        className
      )}
    >
      <Icon className="size-3" />
      {t(KIND_KEYS[kind])}
    </span>
  );
}

type AgentIcon = {
  /** Glyph for a light surface. */
  light: string;
  /** Glyph for a dark surface, when the light glyph would disappear. */
  dark?: string;
};

/**
 * Brand marks for the catalogued agents. Claude Code, Cursor, Codex,
 * OpenCode, Gemini, Antigravity and Cline come from the codeg agent icon set.
 * Windsurf and GitHub Copilot come from Simple Icons (CC0). The monochrome
 * marks include a dark glyph so they stay visible on a dark surface.
 */
const AGENT_ICONS: Record<string, AgentIcon> = {
  "claude-code": { light: claudeCodeIcon },
  cursor: { light: cursorIcon, dark: cursorDarkIcon },
  codex: { light: codexIcon },
  opencode: { light: openCodeIcon, dark: openCodeDarkIcon },
  gemini: { light: geminiIcon },
  antigravity: { light: antigravityIcon, dark: antigravityDarkIcon },
  windsurf: { light: windsurfIcon, dark: windsurfDarkIcon },
  copilot: { light: copilotIcon, dark: copilotDarkIcon },
  cline: { light: clineIcon, dark: clineDarkIcon },
};

function agentMark(agent: string): string {
  const name = agentLabel(agent).replace(/[^A-Za-z]/g, "");
  return (name.slice(0, 2) || agent.slice(0, 2)).toUpperCase();
}

function AgentMark({ agent }: { agent: string }) {
  const icon = AGENT_ICONS[agent];
  if (!icon) {
    return (
      <span className="bg-secondary text-secondary-foreground flex size-4 shrink-0 items-center justify-center rounded text-[9px] font-semibold">
        {agentMark(agent)}
      </span>
    );
  }

  if (!icon.dark) {
    return (
      <img
        src={icon.light}
        alt=""
        aria-hidden
        draggable={false}
        className="block size-4 shrink-0 object-contain"
      />
    );
  }

  return (
    <span className="relative block size-4 shrink-0">
      <img
        src={icon.light}
        alt=""
        aria-hidden
        draggable={false}
        className="block size-4 object-contain dark:hidden"
      />
      <img
        src={icon.dark}
        alt=""
        aria-hidden
        draggable={false}
        className="absolute inset-0 hidden size-4 object-contain dark:block"
      />
    </span>
  );
}

/** An agent's display name with its brand mark, never the raw id alone. */
export function AgentChip({ agent, className }: { agent: string; className?: string }) {
  return (
    <span
      title={agent}
      className={cn(
        "border-border bg-background inline-flex w-fit max-w-full shrink-0 items-center gap-1.5 rounded-md border py-0.5 pr-1.5 pl-0.5 text-xs",
        className
      )}
    >
      <AgentMark agent={agent} />
      <span className="truncate">{agentLabel(agent)}</span>
    </span>
  );
}

export function formatTime(value: number, language: string): string {
  if (!value) return "—";
  // The backend reports Unix seconds, not milliseconds.
  const date = new Date(value * 1000);
  try {
    return date.toLocaleString(language);
  } catch {
    return date.toLocaleString();
  }
}

/** Shortens a long path in the middle, keeping both the root hint and the leaf. */
export function shortenMiddle(value: string, max = 72): string {
  if (value.length <= max) return value;
  const head = Math.ceil((max - 1) / 2);
  const tail = Math.floor((max - 1) / 2);
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

/** The last path segment, for a compact repository or project label. */
export function baseName(value: string): string {
  return value.split(/[\\/]/).filter(Boolean).pop() ?? value;
}

export type PathTextProps = {
  path: string;
  /** Characters kept before the middle ellipsis. */
  maxLength?: number;
  copyable?: boolean;
  /** Omit the inner tooltip when an outer row button is the tooltip trigger. */
  showTooltip?: boolean;
  className?: string;
};

function SplitPath({ short }: { short: string }) {
  const ellipsis = short.indexOf("…");
  if (ellipsis >= 0) {
    const prefix = short.slice(0, ellipsis + 1);
    const tail = short.slice(ellipsis + 1);
    return (
      <span className="flex min-w-0 items-center font-mono text-xs">
        <span className="min-w-0 truncate">{prefix}</span>
        <span className="max-w-full shrink-0 truncate">{tail}</span>
      </span>
    );
  }
  const slash = Math.max(short.lastIndexOf("/"), short.lastIndexOf("\\"));
  if (slash >= 0 && slash < short.length - 1) {
    return (
      <span className="flex min-w-0 items-center font-mono text-xs">
        <span className="min-w-0 truncate">{short.slice(0, slash + 1)}</span>
        <span className="max-w-full shrink-0 truncate">{short.slice(slash + 1)}</span>
      </span>
    );
  }
  return <span className="min-w-0 truncate font-mono text-xs">{short}</span>;
}

/**
 * A path on one line: middle ellipsis with the leaf kept intact, the full
 * value in a tooltip and an optional copy button. Never `break-all` a path
 * into a paragraph.
 */
export function PathText({
  path,
  maxLength = 72,
  copyable = false,
  showTooltip = true,
  className,
}: PathTextProps) {
  const { t } = useAppTranslation();
  const fullPathId = useId();
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const short = shortenMiddle(path, maxLength);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(path);
      setCopyFailed(false);
      setCopied(true);
      toast.success(t("agent-sync.common.pathCopied"));
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopyFailed(true);
      toast.error(t("agent-sync.common.copyFailed"));
    }
  };

  const copyLabel = t("agent-sync.common.copy");

  return (
    <span
      className={cn(
        "relative inline-flex max-w-full min-w-0 flex-wrap items-center gap-1",
        className
      )}
    >
      {showTooltip ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              aria-label={path}
              className={cn(
                "text-muted-foreground min-w-0 cursor-default",
                copyable ? "max-w-[calc(100%-1.75rem)]" : "max-w-full"
              )}
            >
              <SplitPath short={short} />
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-md font-mono break-all">
            {path}
          </TooltipContent>
        </Tooltip>
      ) : (
        <span aria-hidden className="text-muted-foreground max-w-full min-w-0">
          <SplitPath short={short} />
        </span>
      )}
      {copyable && (
        <>
          <span id={fullPathId} className="sr-only">
            {path}
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                className="text-muted-foreground shrink-0"
                aria-label={copyLabel}
                aria-describedby={fullPathId}
                title={copyLabel}
                onClick={() => void copy()}
              >
                {copied ? <Check /> : <Copy />}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-md font-mono break-all">
              {path}
            </TooltipContent>
          </Tooltip>
        </>
      )}
      {copyFailed && (
        <span
          role="alert"
          className="border-destructive/40 bg-destructive/5 text-foreground flex w-full min-w-0 flex-wrap items-center gap-1.5 rounded-md border px-1.5 py-1 text-[11px]"
        >
          <AlertTriangle className="size-3.5 shrink-0 text-red-600 dark:text-red-400" />
          <span className="min-w-0 flex-1 font-mono break-all select-all">{path}</span>
          <Button size="xs" variant="outline" onClick={() => void copy()}>
            {t("agent-sync.common.retry")}
          </Button>
        </span>
      )}
    </span>
  );
}
