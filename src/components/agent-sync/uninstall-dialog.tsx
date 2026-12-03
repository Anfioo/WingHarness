// The uninstall dialog: show the files the removal would delete, then run the
// uninstall with the plain mode. When a file was modified on this machine the
// backend reports it as blocked and the dialog offers the two explicit exits:
// keep the modified files (and drop the asset from `installed`) or force the
// deletion. Modified files are never removed without that choice.

import { RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  agentSyncErrorKey,
  agentSyncUninstall,
  isAgentSyncError,
  type AgentSyncActionError,
  type AssetKind,
  type InstallMapEntry,
  type InstalledSelection,
  type UninstallMode,
  type UninstallOutcome,
} from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAppTranslation } from "@/hooks/use-app-translation";

const KIND_KEYS: Record<AssetKind, string> = {
  skill: "agent-sync.assets.kind.skill",
  mcp: "agent-sync.assets.kind.mcp",
  agent: "agent-sync.assets.kind.agent",
};

function assetKey(kind: AssetKind, id: string): string {
  return `${kind}:${id}`;
}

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
  /** Called after a run so the page reloads the status and asset list. */
  onFinished: () => void;
};

export function UninstallDialog({ open, onOpenChange, entries, onFinished }: UninstallDialogProps) {
  const { t } = useAppTranslation();
  const [busy, setBusy] = useState(false);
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("agent-sync.install.uninstall")}</DialogTitle>
          <DialogDescription>{t("agent-sync.install.modeNormal")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <ul className="space-y-1">
            {entries.map((entry) => (
              <li
                key={assetKey(entry.assetType, entry.assetId)}
                className="flex flex-wrap items-center gap-2 text-xs"
              >
                <Badge variant="outline">{t(KIND_KEYS[entry.assetType])}</Badge>
                <span className="font-mono break-all">{entry.assetId}</span>
                <span className="text-muted-foreground font-mono">{entry.version}</span>
              </li>
            ))}
          </ul>

          {files.length > 0 && (
            <div className="space-y-1">
              <h3 className="text-xs font-medium">{t("agent-sync.assets.files")}</h3>
              <ul className="space-y-0.5">
                {files.map((path) => (
                  <li
                    key={path}
                    className="text-muted-foreground font-mono text-[11px] break-all select-text"
                  >
                    {path}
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
                    <li key={path} className="font-mono text-[11px] break-all">
                      {path}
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
                    <li key={path} className="font-mono text-[11px] break-all">
                      {path}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {outcome.blocked.length > 0 && (
              <div className="space-y-1">
                <h4 className="text-destructive text-xs font-medium">
                  {t("agent-sync.install.blocked")}
                </h4>
                <ul className="space-y-0.5">
                  {outcome.blocked.map((file) => (
                    <li key={file.path} className="break-all">
                      <span className="font-mono text-[11px]">{file.path}</span>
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
          <p className="text-destructive text-xs">{t(agentSyncErrorKey(error))}</p>
        )}

        <DialogFooter>
          {outcome === null ? (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
                {t("agent-sync.common.cancel")}
              </Button>
              <Button
                variant="destructive"
                onClick={() => void runUninstall("normal")}
                disabled={busy || entries.length === 0}
              >
                {busy ? <RefreshCw className="animate-spin" /> : <Trash2 />}
                {t("agent-sync.install.uninstall")}
              </Button>
            </>
          ) : canChooseExit ? (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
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
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              {t("agent-sync.common.close")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
