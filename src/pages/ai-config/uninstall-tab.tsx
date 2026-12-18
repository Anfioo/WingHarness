// The installed tab: everything the install ledger says is on this machine,
// grouped by the global target and by project. Uninstalling an asset removes
// every target recorded for it; the dialog applies the same safe-delete rules
// as the install flow.

import { AlertTriangle, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { agentSyncErrorKey, type InstallMapEntry, type InstalledTargetState } from "@/commands";
import {
  AgentChip,
  KindIcon,
  PathText,
  ToneBadge,
  type Tone,
} from "@/components/agent-sync/display";
import { UninstallDialog } from "@/components/agent-sync/uninstall-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncPage } from "./context";
import { cn } from "@/lib/utils";

const VERIFY_TONES: Record<string, Tone> = {
  ok: "emerald",
  modified: "amber",
  missing: "destructive",
};

function assetKey(kind: InstallMapEntry["assetType"], id: string): string {
  return `${kind}:${id}`;
}

type Group = {
  key: string;
  label: string;
  hint?: string;
  missing?: boolean;
  entries: InstallMapEntry[];
};

export function UninstallTab() {
  const { t } = useAppTranslation();
  const { status } = useAgentSyncPage();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [dialogEntries, setDialogEntries] = useState<InstallMapEntry[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);

  // The ledger keys entries by source, so the same asset id can appear twice
  // (global and project). The tab is asset-centric and its dialog removes every
  // target of the asset, so it shows one row with all targets combined.
  const installMap = useMemo(() => {
    const merged = new Map<string, InstallMapEntry>();
    for (const entry of status.data?.global.installMap ?? []) {
      const key = assetKey(entry.assetType, entry.assetId);
      const existing = merged.get(key);
      if (existing === undefined) {
        merged.set(key, { ...entry, targets: [...entry.targets] });
      } else {
        existing.targets.push(...entry.targets);
      }
    }
    return Array.from(merged.values());
  }, [status.data]);
  const projects = useMemo(() => status.data?.global.projects ?? [], [status.data]);
  const states = useMemo(() => status.data?.installStates ?? [], [status.data]);
  const targets = useMemo(() => status.data?.global.installTargets ?? [], [status.data]);

  const groups = useMemo<Group[]>(() => {
    const global: InstallMapEntry[] = [];
    const byProject = new Map<string, InstallMapEntry[]>();
    for (const entry of installMap) {
      const hasGlobal = entry.targets.some((target) => target.scope === "global");
      if (hasGlobal) global.push(entry);
      for (const target of entry.targets) {
        if (target.scope !== "project" || !target.projectId) continue;
        const list = byProject.get(target.projectId) ?? [];
        if (!list.includes(entry)) list.push(entry);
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
        hint: project?.root,
        missing: project === undefined,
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

  // Several assets can share one config file, so a target's coordinates alone
  // match every asset installed there. The state is narrowed to this asset
  // first, then deduplicated by target coordinates in case the ledger itself
  // recorded the same target twice.
  const statesFor = (entry: InstallMapEntry) => {
    const seen = new Set<string>();
    const result: InstalledTargetState[] = [];
    for (const state of states) {
      if (state.assetType !== entry.assetType || state.assetId !== entry.assetId) continue;
      const matches = entry.targets.some(
        (target) =>
          target.agent === state.agent &&
          target.scope === state.scope &&
          target.projectId === state.projectId &&
          target.path === state.path &&
          target.form === state.form
      );
      if (!matches) continue;
      const key = `${state.agent}:${state.scope}:${state.projectId}:${state.path}:${state.form}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(state);
    }
    return result;
  };

  const scopeLabel = (state: InstalledTargetState) => {
    if (state.scope === "global") return t("agent-sync.install.scopeGlobalShort");
    const project = projects.find((candidate) => candidate.id === state.projectId);
    return `${t("agent-sync.install.scopeProjectShort")} · ${project?.name || state.projectId}`;
  };

  const renderEntry = (entry: InstallMapEntry) => {
    const key = assetKey(entry.assetType, entry.assetId);
    const checked = selected.has(key);
    const inputId = `agent-sync-uninstall-${key.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
    const entryStates = statesFor(entry);

    return (
      <li key={key} className={cn("px-4 py-2.5", checked && "bg-destructive/5")}>
        <div className="flex items-start gap-2.5">
          <Checkbox
            id={inputId}
            className="mt-0.5"
            checked={checked}
            onCheckedChange={() => toggle(entry)}
          />
          <div className="min-w-0 flex-1 space-y-1">
            <label htmlFor={inputId} className="flex cursor-pointer flex-wrap items-center gap-2">
              <KindIcon kind={entry.assetType} className="size-6" />
              <span className="text-sm font-medium break-all">{entry.assetId}</span>
              <span className="text-muted-foreground font-mono text-xs">{entry.version}</span>
            </label>

            {entryStates.length > 0 && (
              <ul className="space-y-1">
                {entryStates.map((state) => (
                  <li
                    key={`${state.assetType}:${state.assetId}:${state.agent}:${state.scope}:${state.projectId}:${state.path}:${state.form}`}
                    className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
                  >
                    <AgentChip agent={state.agent} />
                    <span className="text-muted-foreground">{scopeLabel(state)}</span>
                    <ToneBadge tone={VERIFY_TONES[state.status] ?? "muted"}>
                      {t(`agent-sync.install.verify.${state.status}`, {
                        defaultValue: state.status,
                      })}
                    </ToneBadge>
                    {!targets.includes(state.agent) && (
                      <ToneBadge tone="amber">{t("agent-sync.install.targetRemoved")}</ToneBadge>
                    )}
                    <PathText path={state.path} maxLength={64} copyable />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </li>
    );
  };

  const stale = status.data !== null && status.error !== null;

  return (
    <div className="space-y-3">
      <section className="bg-card shadow-soft flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3">
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-sm font-semibold">{t("agent-sync.uninstallTab.title")}</h2>
          <p className="text-muted-foreground text-xs">
            {t("agent-sync.uninstallTab.description")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground text-xs tabular-nums">
            {t("agent-sync.install.selectedCount", { count: selectedEntries.length })}
          </span>
          <Button
            variant="destructive"
            size="sm"
            onClick={openDialog}
            disabled={selectedEntries.length === 0 || stale}
          >
            <Trash2 />
            {t("agent-sync.uninstallTab.uninstallSelected", {
              count: selectedEntries.length,
            })}
          </Button>
        </div>
      </section>

      {status.loading && status.data === null ? (
        <p className="text-muted-foreground text-sm">{t("agent-sync.loading")}</p>
      ) : status.error !== null && status.data === null ? (
        <section className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm">
          <AlertTriangle className="size-4 shrink-0 text-red-600 dark:text-red-400" />
          <span className="text-foreground min-w-0 flex-1 break-words">
            {t(agentSyncErrorKey(status.error))}
          </span>
          <Button variant="outline" size="sm" onClick={status.refresh} disabled={status.loading}>
            {t("agent-sync.common.retry")}
          </Button>
        </section>
      ) : (
        <>
          {stale && status.error !== null && (
            <div className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs">
              <AlertTriangle className="size-4 shrink-0 text-red-600 dark:text-red-400" />
              <span className="text-foreground min-w-0 flex-1 break-words">
                {t(agentSyncErrorKey(status.error))}
                <span className="text-muted-foreground block">
                  {t("agent-sync.common.staleData")}
                </span>
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={status.refresh}
                disabled={status.loading}
              >
                {t("agent-sync.common.retry")}
              </Button>
            </div>
          )}
          {status.data !== null &&
            (groups.length === 0 ? (
              <section className="border-border bg-card shadow-soft flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-6 py-12 text-center">
                <p className="text-muted-foreground text-sm">
                  {t("agent-sync.uninstallTab.empty")}
                </p>
              </section>
            ) : (
              <>
                {groups.map((group) => (
                  <section
                    key={group.key}
                    className="bg-card shadow-soft overflow-hidden rounded-lg border"
                  >
                    <header className="border-border flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
                      <h3 className="text-sm font-semibold">{group.label}</h3>
                      <span className="text-muted-foreground text-xs tabular-nums">
                        {group.entries.length}
                      </span>
                      {group.hint && <PathText path={group.hint} maxLength={64} className="ml-1" />}
                      {group.missing && (
                        <span className="text-muted-foreground text-xs">
                          {t("agent-sync.uninstallTab.unknownProject")}
                        </span>
                      )}
                    </header>
                    <ul className="divide-border divide-y">{group.entries.map(renderEntry)}</ul>
                  </section>
                ))}
                <p className="text-muted-foreground px-1 text-xs">
                  {t("agent-sync.uninstallTab.allTargetsHint")}
                </p>
              </>
            ))}
        </>
      )}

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
    </div>
  );
}
