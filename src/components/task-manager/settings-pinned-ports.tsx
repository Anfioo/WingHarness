// The pinned-ports control in the task manager partition of Settings.
//
// Every change saves at once through `onChange`; the backend broadcasts the
// new settings, so the connections tab and this window stay in step.

import { useState } from "react";
import { Plus, RotateCcw, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAppTranslation } from "@/hooks/use-app-translation";
import {
  DEFAULT_PINNED_PORTS,
  MAX_PINNED_PORTS,
  isPinnedPort,
  normalizePinnedPorts,
} from "@/lib/task-manager/pinned-ports";
import { cn } from "@/lib/utils";

const MAX_PORT = 65_535;

export function SettingsPinnedPorts({
  ports,
  disabled,
  onChange,
}: {
  ports: readonly number[];
  disabled: boolean;
  onChange: (ports: number[]) => void;
}) {
  const { t } = useAppTranslation();
  const [input, setInput] = useState("");
  const full = ports.length >= MAX_PINNED_PORTS;

  const addPort = () => {
    const trimmed = input.trim();
    const parsed = Number.parseInt(trimmed, 10);
    if (!/^\d+$/.test(trimmed) || parsed < 1 || parsed > MAX_PORT) {
      toast.error(t("taskManager.settings.pinned.invalid"));
      return;
    }
    if (isPinnedPort(ports, parsed)) {
      toast.error(t("taskManager.settings.pinned.duplicate"));
      return;
    }
    if (full) {
      toast.error(t("taskManager.settings.pinned.full"));
      return;
    }
    setInput("");
    onChange(normalizePinnedPorts([...ports, parsed]));
  };

  return (
    <section className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <h3 className="text-sm font-semibold">{t("taskManager.settings.pinned.title")}</h3>
          <p className="text-muted-foreground text-xs">
            {t("taskManager.settings.pinned.description")}
          </p>
        </div>
        <Button
          variant="ghost"
          size="xs"
          disabled={disabled}
          onClick={() => onChange([...DEFAULT_PINNED_PORTS])}
        >
          <RotateCcw />
          {t("taskManager.settings.pinned.reset")}
        </Button>
      </div>

      <div className="flex items-center gap-2">
        <Input
          inputMode="numeric"
          value={input}
          disabled={disabled}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            addPort();
          }}
          placeholder={t("taskManager.settings.pinned.addPlaceholder")}
          aria-label={t("taskManager.settings.pinned.addPlaceholder")}
          className="max-w-48 font-mono"
        />
        <Button
          variant="outline"
          disabled={disabled || input.trim().length === 0}
          onClick={addPort}
        >
          <Plus />
          {t("taskManager.settings.pinned.add")}
        </Button>
      </div>

      <div className="border-border max-h-56 overflow-y-auto rounded-lg border p-2">
        {ports.length === 0 ? (
          <p className="text-muted-foreground px-1 py-2 text-xs">
            {t("taskManager.settings.pinned.empty")}
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {ports.map((port) => (
              <span
                key={port}
                className="bg-muted inline-flex h-7 items-center gap-1 rounded-md pr-1 pl-2 font-mono text-xs"
              >
                {port}
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() =>
                    onChange(normalizePinnedPorts(ports.filter((value) => value !== port)))
                  }
                  aria-label={t("taskManager.connections.actions.unpin", { port })}
                  className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive flex size-5 items-center justify-center rounded transition-colors disabled:opacity-50"
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2">
        <div className="bg-muted h-1 flex-1 overflow-hidden rounded-full">
          <div
            className={cn(
              "h-full rounded-full transition-all",
              full ? "bg-destructive" : "bg-foreground/40"
            )}
            style={{ width: `${(ports.length / MAX_PINNED_PORTS) * 100}%` }}
          />
        </div>
        <span className="text-muted-foreground font-mono text-[11px] tabular-nums">
          {t("taskManager.settings.pinned.count", {
            count: ports.length,
            max: MAX_PINNED_PORTS,
          })}
        </span>
      </div>
    </section>
  );
}
