// The uninstall dialog: show the files the removal would delete, then run the
// uninstall with the plain mode. When a file was modified on this machine the
// backend reports it as blocked and the dialog offers the two explicit exits:
// keep the modified files (and drop the asset from `installed`) or force the
// deletion. Modified files are never removed without that choice.

import { AlertTriangle, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  agentSyncErrorKey,
  agentSyncUninstall,
  isAgentSyncError,
  type AgentSyncActionError,
  type InstallMapEntry,
  type InstallSourceRequest,
  type InstalledSelection,
  type UninstallMode,
  type UninstallOutcome,
} from "@/commands";
import { AgentChip, PathText } from "@/components/agent-sync/display";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { useAppTranslation } from "@/hooks/use-app-translation";

/** One target row: several source entries can share the same destination. */
type TargetRow = {
  key: string;
  agent: string;
  scope: string;
  projectId: string;
  path: string;
  assetIds: string[];
};

/** Builds the uninstall request selection from the install-map entries. */
function buildSelection(entries: InstallMapEntry[]): InstalledSelection {
  const selection: InstalledSelection = { skills: [], mcp: [], agents: [] };

  for (const entry of entries) {
    if (entry.assetType === "skill") selection.skills.push(entry.assetId);
    else if (entry.assetType === "mcp") selection.mcp.push(entry.assetId);
    else selection.agents.push(entry.assetId);
  }

  return selection;
}

export type UninstallDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The install-map entries captured when the dialog opened. */
  entries: InstallMapEntry[];
  /** When present, only this source's targets are removed. */
  source?: InstallSourceRequest | null;
  /** Called after a run so the page reloads the status and asset list. */
  onFinished: () => void;
};

export function UninstallDialog({
  open,
  onOpenChange,
  entries,
  source,
  onFinished,
}: UninstallDialogProps) {
  const { t } = useAppTranslation();
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const [outcome, setOutcome] = useState<UninstallOutcome | null>(null);
  const [error, setError] = useState<AgentSyncActionError | null>(null);
  const [lastMode, setLastMode] = useState<UninstallMode | null>(null);

  useEffect(() => {
    if (!open) return;
    setBusy(false);
    setOutcome(null);
    setError(null);
    setLastMode(null);
  }, [open]);

  // Several source entries can carry the same destination (the same asset
  // installed from two sources, or two assets sharing a managed region).
  // Deduplicate by the target identity so the dialog lists each destination
  // exactly once.
  const targets = useMemo<TargetRow[]>(() => {
    const rows = new Map<string, TargetRow>();
    for (const entry of entries) {
      for (const target of entry.targets) {
        const key = `${target.agent}:${target.scope}:${target.projectId}:${target.path}`;
        const existing = rows.get(key);
        if (existing) {
          if (!existing.assetIds.includes(entry.assetId)) {
            existing.assetIds.push(entry.assetId);
          }
          continue;
        }
        rows.set(key, {
          key,
          agent: target.agent,
          scope: target.scope,
          projectId: target.projectId,
          path: target.path,
          assetIds: [entry.assetId],
        });
      }
    }
    return Array.from(rows.values()).sort((left, right) => left.key.localeCompare(right.key));
  }, [entries]);

  const files = useMemo(() => {
    const paths = new Set<string>();
    for (const entry of entries) {
      for (const target of entry.targets) {
        for (const file of target.files) paths.add(file.path);
      }
    }
    return Array.from(paths).sort();
  }, [entries]);

  const runUninstall = async (mode: UninstallMode) => {
    setBusy(true);
    setError(null);
    setLastMode(mode);

    try {
      const result = await agentSyncUninstall({
        selection: buildSelection(entries),
        mode,
        source: source ?? null,
      });
      setOutcome(result);
      onFinished();
    } catch (cause: unknown) {
      console.error("Agent-sync uninstall action failed:", cause);
      const code = isAgentSyncError(cause) ? cause.code : "unknown";
      setError(code);
      toast.error(t(agentSyncErrorKey(code)));
    } finally {
      setBusy(false);
    }
  };

  const canChooseExit = outcome !== null && outcome.blocked.length > 0 && lastMode === "normal";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        showCloseButton={!busy}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (busy) event.preventDefault();
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelRef.current?.focus();
        }}
        className="flex max-h-[85vh] flex-col overflow-hidden sm:max-w-2xl"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{t("agent-sync.install.uninstall")}</DialogTitle>
          <DialogDescription>{t("agent-sync.install.modeNormal")}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          <div className="space-y-2">
            <ul className="space-y-1">
              {targets.map((target) => (
                <li key={target.key} className="flex flex-wrap items-center gap-2 text-xs">
                  <AgentChip agent={target.agent} />
                  <span className="text-muted-foreground">
                    {target.scope === "global"
                      ? t("agent-sync.install.scopeGlobalShort")
                      : `${t("agent-sync.install.scopeProjectShort")} · ${target.projectId}`}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono" title={target.path}>
                    {target.path}
                  </span>
                  <span
                    className="text-muted-foreground truncate"
                    title={target.assetIds.join(", ")}
                  >
                    {target.assetIds.join(", ")}
                  </span>
                </li>
              ))}
            </ul>

            {files.length > 0 && (
              <div className="space-y-1">
                <h3 className="text-xs font-medium">{t("agent-sync.assets.files")}</h3>
                <ul className="space-y-0.5">
                  {files.map((path) => (
                    <li key={path}>
                      <PathText path={path} maxLength={72} copyable />
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {outcome !== null && (
            <div className="border-border space-y-2 rounded-lg border px-3 py-2 text-sm">
              {outcome.removed.length > 0 && (
                <div className="space-y-1">
                  <h4 className="text-xs font-medium">{t("agent-sync.install.uninstall")}</h4>
                  <ul className="space-y-0.5">
                    {outcome.removed.map((path) => (
                      <li key={path}>
                        <PathText path={path} maxLength={72} />
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {outcome.kept.length > 0 && (
                <div className="space-y-1">
                  <h4 className="text-xs font-medium">{t("agent-sync.install.modeKeep")}</h4>
                  <ul className="space-y-0.5">
                    {outcome.kept.map((path) => (
                      <li key={path}>
                        <PathText path={path} maxLength={72} />
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {outcome.blocked.length > 0 && (
                <div className="space-y-1">
                  <h4 className="text-foreground inline-flex items-center gap-1.5 text-xs font-medium">
                    <AlertTriangle className="size-3.5 shrink-0 text-red-600 dark:text-red-400" />
                    {t("agent-sync.install.blocked")}
                  </h4>
                  <ul className="space-y-0.5">
                    {outcome.blocked.map((file) => (
                      <li key={file.path} className="flex flex-wrap items-baseline gap-1">
                        <PathText path={file.path} maxLength={64} />
                        {file.reason && (
                          <span className="text-muted-foreground text-xs"> — {file.reason}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {outcome.warnings.length > 0 && (
                <div className="space-y-1">
                  <h4 className="text-xs font-medium">{t("agent-sync.install.warnings")}</h4>
                  <ul className="space-y-0.5 text-xs">
                    {outcome.warnings.map((warning, index) => (
                      <li key={`${warning}:${index}`} className="break-words">
                        {warning}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {error !== null && (
            <p className="text-foreground flex items-start gap-1.5 text-xs break-words">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
              <span className="min-w-0 flex-1">{t(agentSyncErrorKey(error))}</span>
            </p>
          )}
        </div>

        <DialogFooter className="shrink-0 flex-wrap">
          {outcome === null ? (
            <>
              <Button
                ref={cancelRef}
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={busy}
              >
                {t("agent-sync.common.cancel")}
              </Button>
              <Button
                variant="destructive"
                onClick={() => void runUninstall("normal")}
                disabled={busy || entries.length === 0}
              >
                {busy ? <RefreshCw className="animate-spin" /> : <Trash2 />}
                {busy ? t("agent-sync.install.uninstalling") : t("agent-sync.install.uninstall")}
              </Button>
            </>
          ) : canChooseExit ? (
            <>
              <Button
                ref={cancelRef}
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={busy}
              >
                {t("agent-sync.common.cancel")}
              </Button>
              <Button variant="outline" onClick={() => void runUninstall("keep")} disabled={busy}>
                {t("agent-sync.install.modeKeep")}
              </Button>
              <Button
                variant="destructive"
                onClick={() => void runUninstall("force")}
                disabled={busy}
              >
                {t("agent-sync.install.modeForce")}
              </Button>
            </>
          ) : (
            <Button
              ref={cancelRef}
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={busy}
            >
              {t("agent-sync.common.close")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
