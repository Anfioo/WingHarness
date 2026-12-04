// The uninstall tab: everything the install ledger says is on this machine,
// grouped by the global target and by project. Uninstalling an asset removes
// every target recorded for it; the dialog applies the same safe-delete rules
// as the install panel.

import { Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import {
  agentSyncErrorKey,
  type AssetKind,
  type InstallMapEntry,
  type InstalledTargetState,
} from "@/commands";
import { UninstallDialog } from "@/components/agent-sync/uninstall-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncStatus } from "@/hooks/use-agent-sync-status";
import { cn } from "@/lib/utils";

const KIND_KEYS: Record<AssetKind, string> = {
  skill: "agent-sync.assets.kind.skill",
  mcp: "agent-sync.assets.kind.mcp",
  agent: "agent-sync.assets.kind.agent",
};

function assetKey(kind: AssetKind, id: string): string {
  return `${kind}:${id}`;
}

function targetKey(target: InstalledTargetState): string {
  return `${target.agent}:${target.scope}:${target.projectId}:${target.path}`;
}

type Group = {
  key: string;
  label: string;
  hint?: string;
  entries: InstallMapEntry[];
};

export function UninstallTab() {
  const { t } = useAppTranslation();
  const status = useAgentSyncStatus();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [dialogEntries, setDialogEntries] = useState<InstallMapEntry[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);

  const installMap = useMemo(() => status.data?.global.installMap ?? [], [status.data]);
  const projects = useMemo(() => status.data?.global.projects ?? [], [status.data]);
  const states = useMemo(() => status.data?.installStates ?? [], [status.data]);

  const groups = useMemo<Group[]>(() => {
    const global: InstallMapEntry[] = [];
    const byProject = new Map<string, InstallMapEntry[]>();
    for (const entry of installMap) {
      const hasGlobal = entry.targets.some((target) => target.scope === "global");
      if (hasGlobal) global.push(entry);
      for (const target of entry.targets) {
        if (target.scope !== "project" || !target.projectId) continue;
        const list = byProject.get(target.projectId) ?? [];
        if (!list.some((existing) => existing === entry)) list.push(entry);
        byProject.set(target.projectId, list);
      }
    }

    const result: Group[] = [];
    if (global.length > 0) {
      result.push({ key: "global", label: t("agent-sync.uninstallTab.global"), entries: global });
    }
    for (const [id, entries] of [...byProject.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const project = projects.find((candidate) => candidate.id === id);
      result.push({
        key: `project:${id}`,
        label: project?.name || id,
        hint: project?.root ?? t("agent-sync.uninstallTab.unknownProject"),
        entries,
      });
    }
    return result;
  }, [installMap, projects, t]);

  const selectedEntries = useMemo(
    () => installMap.filter((entry) => selected.has(assetKey(entry.assetType, entry.assetId))),
    [installMap, selected]
  );

  const toggle = (entry: InstallMapEntry) => {
    const key = assetKey(entry.assetType, entry.assetId);
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const openDialog = () => {
    setDialogEntries(selectedEntries);
    setDialogOpen(true);
  };

  const statesFor = (entry: InstallMapEntry) =>
    states.filter(
      (state) => state.assetType === entry.assetType && state.assetId === entry.assetId
    );

  const renderEntry = (entry: InstallMapEntry) => {
    const key = assetKey(entry.assetType, entry.assetId);
    const checked = selected.has(key);

    return (
      <div
        key={key}
        className={cn(
          "border-border space-y-1 rounded-md border px-3 py-2 text-xs",
          checked && "border-destructive/40 bg-destructive/5"
        )}
      >
        <label className="flex cursor-pointer flex-wrap items-center gap-2">
          <input
            type="checkbox"
            className="accent-primary size-4 shrink-0"
            checked={checked}
            onChange={() => toggle(entry)}
          />
          <Badge variant="outline">{t(KIND_KEYS[entry.assetType])}</Badge>
          <span className="font-mono break-all">{entry.assetId}</span>
          <span className="text-muted-foreground font-mono">{entry.version}</span>
        </label>
        <ul className="ml-6 space-y-0.5">
          {statesFor(entry).map((state) => (
            <li key={targetKey(state)} className="break-all">
              <span className="text-muted-foreground">
                {state.agent} · {state.scope}
                {state.projectId ? ` · ${state.projectId}` : ""} · {state.form}
              </span>{" "}
              <span className="font-mono">{state.path}</span>{" "}
              <Badge variant="outline">{t(`agent-sync.install.verify.${state.status}`)}</Badge>
            </li>
          ))}
        </ul>
      </div>
    );
  };

  return (
    <section className="border-border bg-card shadow-soft space-y-4 rounded-lg border p-4">
      <header className="space-y-1">
        <h2 className="text-sm font-medium">{t("agent-sync.uninstallTab.title")}</h2>
        <p className="text-muted-foreground text-sm">{t("agent-sync.uninstallTab.description")}</p>
      </header>

      {status.error !== null && (
        <p className="text-destructive text-xs">{t(agentSyncErrorKey(status.error))}</p>
      )}

      {status.loading && status.data === null ? (
        <p className="text-muted-foreground text-sm">{t("agent-sync.loading")}</p>
      ) : groups.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("agent-sync.uninstallTab.empty")}</p>
      ) : (
        <div className="space-y-3">
          {groups.map((group) => (
            <div key={group.key} className="space-y-1.5">
              <div className="flex flex-wrap items-baseline gap-2">
                <h3 className="text-sm font-medium">{group.label}</h3>
                {group.hint && (
                  <span className="text-muted-foreground font-mono text-xs break-all">
                    {group.hint}
                  </span>
                )}
              </div>
              <div className="grid gap-1.5 lg:grid-cols-2">{group.entries.map(renderEntry)}</div>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="destructive"
          size="sm"
          onClick={openDialog}
          disabled={selectedEntries.length === 0}
        >
          <Trash2 />
          {t("agent-sync.uninstallTab.uninstallSelected", {
            count: selectedEntries.length,
          })}
        </Button>
        <span className="text-muted-foreground text-xs">
          {t("agent-sync.uninstallTab.allTargetsHint")}
        </span>
      </div>

      <UninstallDialog
        open={dialogOpen}
        entries={dialogEntries}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) {
            setDialogEntries([]);
            setSelected(new Set<string>());
            status.refresh();
          }
        }}
        onFinished={status.refresh}
      />
    </section>
  );
}
