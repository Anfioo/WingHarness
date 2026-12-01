import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ExternalAction } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { CopyButton } from "./copy-button";

type ExternalChecklistProps = {
  actions: ExternalAction[];
};

type CheckState = "todo" | "done" | "skipped";

function initialStates(actions: ExternalAction[]): Record<string, CheckState> {
  const states: Record<string, CheckState> = {};
  for (const action of actions) {
    states[action.id] =
      action.status === "done" || action.status === "skipped" ? action.status : "todo";
  }
  return states;
}

/**
 * The "after restore" list. Every entry is a manual step: the app never writes
 * the registry, installs services or touches a keychain. The done/skipped marks
 * live only in this component (plan Q21) — they are not sent to the backend.
 */
export function ExternalChecklist({ actions }: ExternalChecklistProps) {
  const { t } = useAppTranslation();
  const [states, setStates] = useState<Record<string, CheckState>>(() => initialStates(actions));

  if (actions.length === 0) return null;

  const mark = (id: string, next: CheckState) => {
    setStates((current) => ({ ...current, [id]: current[id] === next ? "todo" : next }));
  };

  return (
    <ul className="space-y-3">
      {actions.map((action) => {
        const state = states[action.id] ?? "todo";
        const title = t(`backup.external.${action.id}.title`, { defaultValue: action.id });
        const detail = t(`backup.external.${action.id}.detail`, {
          defaultValue: action.note || action.id,
        });

        return (
          <li key={action.id} className="space-y-1.5 rounded-lg border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">{title}</span>
              {state !== "todo" && (
                <Badge variant="secondary">
                  {state === "done" ? t("backup.common.done") : t("backup.report.skipped")}
                </Badge>
              )}
            </div>
            <p className="text-muted-foreground text-xs">{detail}</p>
            {action.commands.length > 0 && (
              <ul className="space-y-1">
                {action.commands.map((command, index) => (
                  <li key={`${command}-${index}`} className="flex items-center gap-2">
                    <code
                      className="bg-muted min-w-0 flex-1 truncate rounded px-2 py-1 font-mono text-xs"
                      title={command}
                    >
                      {command}
                    </code>
                    <CopyButton value={command} label={command} />
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap gap-2 pt-0.5">
              <Button
                type="button"
                variant={state === "done" ? "secondary" : "outline"}
                size="xs"
                onClick={() => mark(action.id, "done")}
              >
                {t("backup.common.done")}
              </Button>
              <Button
                type="button"
                variant={state === "skipped" ? "secondary" : "outline"}
                size="xs"
                onClick={() => mark(action.id, "skipped")}
              >
                {t("backup.report.skipped")}
              </Button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
