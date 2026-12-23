import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { AlertTriangle, Blocks, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  mcphubImportServers,
  mcphubListServers,
  mcphubRegenerateCache,
  mcphubRemoveServer,
  mcphubSetServerEnabled,
  mcphubUpdateServer,
  type ServerView,
} from "@/commands";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Badge, InlineError, Switch } from "./ui-bits";

/** Keys whose values look like secrets (tokens / keys / passwords). */
const SECRET_KEY_RE = /token|secret|password|api[-_]?key|private[_-]?key|secret[_-]?key/i;

/** Count secret-looking fields inside a JSON text (best-effort, non-throwing). */
function countSecretFields(jsonText: string): number {
  if (!jsonText.trim()) return 0;
  try {
    let count = 0;
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          if (SECRET_KEY_RE.test(k)) count++;
          walk(v);
        }
      }
    };
    walk(JSON.parse(jsonText));
    return count;
  } catch {
    return 0;
  }
}

/** Build the JSON preview we prefill into the edit dialog. */
function buildEditJson(server: ServerView): string {
  return JSON.stringify(
    {
      name: server.name,
      command: server.command,
      args: server.args,
      env: {},
    },
    null,
    2
  );
}

/** Parse the edit-dialog JSON back into a ServerConfigInput-shaped payload. */
function parseEditJson(jsonText: string, fallbackName: string) {
  const parsed = JSON.parse(jsonText) as Record<string, unknown>;
  if (typeof parsed.command !== "string" || !parsed.command) {
    throw new Error("missing command");
  }
  const args = Array.isArray(parsed.args) ? parsed.args.map(String) : [];
  const env =
    parsed.env && typeof parsed.env === "object"
      ? Object.fromEntries(
          Object.entries(parsed.env as Record<string, unknown>).map(([k, v]) => [k, String(v)])
        )
      : {};
  return {
    name: typeof parsed.name === "string" && parsed.name ? parsed.name : fallbackName,
    command: parsed.command,
    args,
    env,
    pool: typeof parsed.pool === "number" ? parsed.pool : 1,
  };
}

export function ServersTab({ onChanged }: { onChanged: () => void }) {
  const { t } = useAppTranslation();
  const tableId = useId();
  const [servers, setServers] = useState<ServerView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ServerView | null>(null);
  const [jsonText, setJsonText] = useState("");
  const [saving, setSaving] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [removing, setRemoving] = useState<ServerView | null>(null);
  const [removingBusy, setRemovingBusy] = useState(false);
  const regeneratingRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await mcphubListServers();
      setServers(list);
      setLoadError(false);
    } catch (error) {
      console.error("mcphub list servers:", error);
      setLoadError(true);
    } finally {
      setLoading(false);
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const secretCount = useMemo(() => countSecretFields(jsonText), [jsonText]);

  const openAdd = () => {
    setEditing(null);
    setJsonText("");
    setDialogOpen(true);
  };

  const openEdit = (server: ServerView) => {
    setEditing(server);
    setJsonText(buildEditJson(server));
    setDialogOpen(true);
  };

  const handleSubmit = async () => {
    if (!jsonText.trim()) {
      toast.error(t("mcphub.servers.importEmpty"));
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        const payload = parseEditJson(jsonText, editing.name);
        await mcphubUpdateServer(payload);
        toast.success(t("mcphub.servers.saved"));
      } else {
        const result = await mcphubImportServers({ json: jsonText });
        toast.success(
          t("mcphub.servers.importDone", {
            ok: result.ok,
            failed: result.failed,
            tools: result.tools,
          })
        );
      }
      setDialogOpen(false);
      await load();
      onChanged();
    } catch (error) {
      console.error("mcphub save server:", error);
      toast.error(editing ? t("mcphub.servers.saveFailed") : t("mcphub.servers.importInvalid"));
    } finally {
      setSaving(false);
    }
  };

  const handleRegenerate = async () => {
    if (regeneratingRef.current) return;
    regeneratingRef.current = true;
    setRegenerating(true);
    try {
      await mcphubRegenerateCache();
      toast.success(t("mcphub.regenerated"));
      await load();
      onChanged();
    } catch (error) {
      console.error("mcphub regenerate:", error);
      toast.error(t("mcphub.regenerateFailed"));
    } finally {
      regeneratingRef.current = false;
      setRegenerating(false);
    }
  };

  const handleRemove = async () => {
    if (!removing || removingBusy) return;
    setRemovingBusy(true);
    try {
      await mcphubRemoveServer(removing.name);
      toast.success(t("mcphub.servers.removed", { name: removing.name }));
      setRemoving(null);
      await load();
      onChanged();
    } catch (error) {
      console.error("mcphub remove server:", error);
      toast.error(t("mcphub.servers.removeFailed"));
    } finally {
      setRemovingBusy(false);
    }
  };

  const handleToggleEnabled = async (server: ServerView, next: boolean) => {
    try {
      await mcphubSetServerEnabled(server.name, next);
      await load();
    } catch (error) {
      console.error("mcphub set enabled:", error);
      toast.error(t("mcphub.tools.toggleFailed"));
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-sm tabular-nums">
          {t("mcphub.statServers")} · {servers.length}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleRegenerate()}
            disabled={regenerating}
            aria-busy={regenerating}
          >
            {regenerating ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Blocks className="size-4" />
            )}
            {regenerating ? t("mcphub.regenerating") : t("mcphub.regenerateCache")}
          </Button>
          <Button size="sm" onClick={openAdd}>
            <Plus className="size-4" />
            {t("mcphub.servers.add")}
          </Button>
        </div>
      </div>

      {!loaded && loading ? (
        <div className="flex h-32 items-center justify-center gap-2 text-sm">
          <Loader2 className="size-4 animate-spin" />
          {t("mcphub.loading")}
        </div>
      ) : loadError && servers.length === 0 ? (
        <InlineError
          message={t("mcphub.servers.loadFailed")}
          onRetry={() => void load()}
          retrying={loading}
        />
      ) : servers.length === 0 ? (
        <div className="border-border/60 rounded-lg border border-dashed p-8 text-center text-sm">
          <p className="text-muted-foreground">{t("mcphub.servers.empty")}</p>
        </div>
      ) : (
        <>
          {loadError && (
            <InlineError
              message={t("mcphub.servers.loadFailed")}
              detail={t("mcphub.staleHint")}
              onRetry={() => void load()}
              retrying={loading}
            />
          )}
          <div className="border-border overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[820px] text-sm">
              <thead>
                <tr className="bg-muted/60 text-muted-foreground border-b text-left text-xs">
                  <th className="px-3 py-2 font-medium">{t("mcphub.servers.colName")}</th>
                  <th className="px-3 py-2 font-medium">{t("mcphub.servers.colCommand")}</th>
                  <th className="px-3 py-2 font-medium">{t("mcphub.servers.colStatus")}</th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t("mcphub.servers.colTools")}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t("mcphub.servers.colLatency")}
                  </th>
                  <th className="px-3 py-2 font-medium">{t("mcphub.servers.colEnabled")}</th>
                  <th className="w-20 px-3 py-2 text-right font-medium">
                    {t("mcphub.servers.colActions")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {servers.map((server, index) => {
                  const nameId = `${tableId}-name-${index}`;
                  const purposeId = `${tableId}-purpose-${index}`;
                  const editLabel = t("mcphub.servers.editNamed", { name: server.name });
                  const removeLabel = t("mcphub.servers.removeNamed", { name: server.name });
                  return (
                    <tr
                      key={server.name}
                      className="hover:bg-muted/40 focus-within:bg-muted/40 border-b last:border-b-0"
                    >
                      <td id={nameId} className="px-3 py-2 font-medium break-words">
                        <span className="flex flex-wrap items-center gap-2">
                          {server.name}
                          {server.builtin && (
                            <Badge tone="blue">{t("app.sidebarManager.iconBuiltin")}</Badge>
                          )}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <code className="bg-muted block max-w-[32rem] rounded px-1.5 py-0.5 font-mono text-xs break-all whitespace-pre-wrap">
                          {server.command || "—"} {server.command ? server.args.join(" ") : ""}
                        </code>
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-1">
                          <Badge tone={server.running ? "green" : "gray"}>
                            {server.running
                              ? t("mcphub.servers.statusRunning")
                              : t("mcphub.servers.statusStopped")}
                          </Badge>
                          {server.running && (
                            <Badge tone={server.healthy ? "green" : "amber"}>
                              {server.healthy
                                ? t("mcphub.servers.statusHealthy")
                                : t("mcphub.servers.statusUnhealthy")}
                            </Badge>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{server.toolCount}</td>
                      <td className="px-3 py-2 text-right font-mono text-xs whitespace-nowrap tabular-nums">
                        {server.lastLatencyMs != null
                          ? t("mcphub.servers.latencyMs", { ms: server.lastLatencyMs })
                          : "—"}
                      </td>
                      <td className="px-3 py-2">
                        <span id={purposeId} className="sr-only">
                          {t("mcphub.servers.togglePurpose")}
                        </span>
                        <Switch
                          checked={server.enabled}
                          disabled={server.builtin}
                          onChange={(next) => void handleToggleEnabled(server, next)}
                          aria-labelledby={`${nameId} ${purposeId}`}
                        />
                      </td>
                      <td className="w-20 px-3 py-2">
                        {!server.builtin && (
                          <div className="flex justify-end gap-1">
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  onClick={() => openEdit(server)}
                                  aria-label={editLabel}
                                  className="focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
                                >
                                  <Pencil className="size-3.5" aria-hidden />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>{editLabel}</TooltipContent>
                            </Tooltip>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  onClick={() => setRemoving(server)}
                                  aria-label={removeLabel}
                                  className="focus-visible:outline-foreground ml-1 text-red-600 hover:text-red-700 focus-visible:outline-2 focus-visible:outline-offset-2 dark:text-red-400 dark:hover:text-red-300"
                                >
                                  <Trash2 className="size-3.5" aria-hidden />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>{removeLabel}</TooltipContent>
                            </Tooltip>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Add (JSON paste) / Edit (JSON) dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editing
                ? t("mcphub.servers.dialogEditTitle")
                : t("mcphub.servers.dialogImportTitle")}
            </DialogTitle>
            <DialogDescription>
              {editing ? editing.name : t("mcphub.servers.dialogImportDesc")}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <textarea
              className="border-input bg-background focus-visible:outline-foreground rounded-md border px-3 py-2 font-mono text-sm shadow-xs outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
              rows={10}
              value={jsonText}
              onChange={(e) => setJsonText(e.target.value)}
              placeholder={t("mcphub.servers.importPlaceholder")}
              spellCheck={false}
            />
            {secretCount > 0 && (
              <p className="text-foreground flex items-center gap-1.5 text-xs">
                <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                {t("mcphub.servers.secretDetected", { count: secretCount })}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              {t("mcphub.servers.cancel")}
            </Button>
            <Button onClick={() => void handleSubmit()} disabled={saving}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : null}
              {editing ? t("mcphub.servers.submitUpdate") : t("mcphub.servers.import")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete confirm */}
      <Dialog
        open={!!removing}
        onOpenChange={(open) => {
          if (!open && !removingBusy) setRemoving(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("mcphub.servers.remove")}</DialogTitle>
            <DialogDescription>
              {t("mcphub.servers.removeConfirm", { name: removing?.name ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)} disabled={removingBusy}>
              {t("mcphub.servers.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleRemove()}
              disabled={removingBusy}
            >
              {removingBusy ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Trash2 className="size-4" />
              )}
              {t("mcphub.servers.remove")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
