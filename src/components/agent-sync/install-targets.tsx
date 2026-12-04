// Target-agent multi-select for the install panel.
//
// The catalog mirrors `AgentId::ALL` in `src-tauri/agent-sync-core/src/model.rs`.
// No command exposes it yet, so the list lives here until a catalog DTO exists
// (recorded in the F2 hand-off). The chosen set is persisted by the panel with
// `agentSyncTargetsSet`.

import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

/** Mirrors `AgentId::ALL`; keep in step with the engine. */
export const AGENT_IDS = [
  "claude-code",
  "cursor",
  "windsurf",
  "copilot",
  "codex",
  "opencode",
  "gemini",
  "antigravity",
  "cline",
] as const;

export type InstallTargetsProps = {
  /** Agents to render: the selected assets' supportedAgents union. */
  agents: readonly string[];
  /** The saved target set. */
  selected: string[];
  /** Agents in `agents` whose capability rejects the current selection. */
  unavailable: string[];
  /** Why each unavailable agent cannot be used, from the engine plan. */
  reasons?: Partial<Record<string, string>>;
  /** True while the set is being persisted or another action runs. */
  disabled: boolean;
  onToggle: (agent: string, checked: boolean) => void;
};

export function InstallTargets({
  agents,
  selected,
  unavailable,
  reasons,
  disabled,
  onToggle,
}: InstallTargetsProps) {
  const { t } = useAppTranslation();

  return (
    <div className="space-y-2">
      <div className="space-y-0.5">
        <h3 className="text-sm font-medium">{t("agent-sync.install.targets")}</h3>
        <p className="text-muted-foreground text-xs">{t("agent-sync.install.targetsHint")}</p>
      </div>

      <div className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-3">
        {agents.map((agent) => {
          const isUnavailable = unavailable.includes(agent);
          const isDisabled = disabled || isUnavailable;

          return (
            <label
              key={agent}
              title={
                isUnavailable
                  ? (reasons?.[agent] ?? t("agent-sync.install.targetsHint"))
                  : undefined
              }
              className={cn(
                "border-border flex items-center gap-2 rounded-md border px-3 py-1.5 text-xs",
                isDisabled ? "opacity-60" : "hover:bg-accent/30 cursor-pointer"
              )}
            >
              <input
                type="checkbox"
                className="accent-primary size-4 shrink-0"
                checked={selected.includes(agent)}
                disabled={isDisabled}
                onChange={(event) => onToggle(agent, event.target.checked)}
              />
              <span className="font-mono break-all">{agent}</span>
            </label>
          );
        })}
      </div>
    </div>
  );
}
