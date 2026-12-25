import { useCallback, useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  AlertTriangle,
  ArrowLeftRight,
  Copy,
  Globe,
  Loader2,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  Square,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import {
  serverForwardAdd,
  serverForwardList,
  serverForwardRemove,
  serverForwardSetPersisted,
  serverForwardStart,
  serverForwardStop,
  serverForwardUpdate,
} from "@/commands/services/servers";
import type {
  ForwardKind,
  ForwardRule,
  ForwardRuleInput,
  ServerForwardsEvent,
} from "@/commands/services/servers/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { errorText, serverErrorCodeKey } from "@/lib/servers/format";
import { cn } from "@/lib/utils";

const FORWARDS_EVENT = "server:forwards-changed";

export type ForwardTabProps = {
  profileId: string;
  connected: boolean;
  /** Opens a local forward's target in the server's browser view. */
  onOpenInBrowser: (url: string) => void;
};

type DialogState = {
  kind: ForwardKind;
  bindHost: string;
  bindPort: string;
  targetHost: string;
  targetPort: string;
  persist: boolean;
};

const EMPTY_DIALOG: DialogState = {
  kind: "local",
  bindHost: "127.0.0.1",
  bindPort: "",
  targetHost: "127.0.0.1",
  targetPort: "",
  persist: false,
};

function hostPort(host: string, port: number | string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]:${port}` : `${host}:${port}`;
}

function parsePort(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) return Number.NaN;
  const value = Number(trimmed);
  return value >= 1 && value <= 65535 ? value : Number.NaN;
}

/**
 * The port forwarding view of one server: manual local and remote rules plus
 * the temporary rules the server browser creates, with start/stop, persistence
 * and editing.
 */
export default function ForwardTab({ profileId, connected, onOpenInBrowser }: ForwardTabProps) {
  const { t } = useAppTranslation();
  const [rules, setRules] = useState<ForwardRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ForwardRule | null>(null);
  const [form, setForm] = useState<DialogState>(EMPTY_DIALOG);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const requestVersion = useRef(0);

  const describe = useCallback(
    (failure: unknown) => {
      const key = serverErrorCodeKey(failure);
      return key ? t(key, { defaultValue: errorText(failure) }) : errorText(failure);
    },
    [t]
  );

  const load = useCallback(async () => {
    const version = ++requestVersion.current;
    try {
      const list = await serverForwardList(profileId);
      if (version !== requestVersion.current) return;
      setRules(list);
      setLoadError(null);
    } catch (failure) {
      if (version === requestVersion.current) setLoadError(describe(failure));
    } finally {
      if (version === requestVersion.current) setLoading(false);
    }
  }, [describe, profileId]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load, connected]);

  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    void listen<ServerForwardsEvent>(FORWARDS_EVENT, (event) => {
      if (disposed || event.payload.profileId !== profileId) return;
      void load();
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [load, profileId]);

  const run = useCallback(
    async (ruleId: string, work: () => Promise<unknown>) => {
      setBusyId(ruleId);
      try {
        await work();
        await load();
      } catch (failure) {
        toast.error(describe(failure));
      } finally {
        setBusyId(null);
      }
    },
    [describe, load]
  );

  const openAdd = (kind: ForwardKind = "local") => {
    setEditing(null);
    setForm({ ...EMPTY_DIALOG, kind });
    setFormError(null);
    setDialogOpen(true);
  };

  const openEdit = (rule: ForwardRule) => {
    setEditing(rule);
    setForm({
      kind: rule.kind,
      bindHost: rule.bindHost,
      bindPort: rule.bindPort === null ? "" : String(rule.bindPort),
      targetHost: rule.targetHost,
      targetPort: String(rule.targetPort),
      persist: rule.persisted,
    });
    setFormError(null);
    setDialogOpen(true);
  };

  const saveRule = async () => {
    const targetHost = form.targetHost.trim();
    const bindHost = form.kind === "local" ? "127.0.0.1" : form.bindHost.trim();
    const targetPort = parsePort(form.targetPort);
    const bindPort = parsePort(form.bindPort);

    if (!targetHost) {
      setFormError(t("servers.forward.validation.hostRequired"));
      return;
    }
    if (form.kind === "remote" && !bindHost) {
      setFormError(t("servers.forward.validation.hostRequired"));
      return;
    }
    if (targetPort === null || Number.isNaN(targetPort)) {
      setFormError(
        form.targetPort.trim()
          ? t("servers.forward.validation.portInvalid")
          : t("servers.forward.validation.portRequired")
      );
      return;
    }
    if (bindPort !== null && Number.isNaN(bindPort)) {
      setFormError(t("servers.forward.validation.portInvalid"));
      return;
    }

    const input: ForwardRuleInput = {
      kind: form.kind,
      bindHost,
      bindPort,
      targetHost,
      targetPort,
      persist: form.persist,
    };
    setSaving(true);
    setFormError(null);
    try {
      if (editing) await serverForwardUpdate(editing.id, input);
      else await serverForwardAdd(profileId, input);
      setDialogOpen(false);
      await load();
    } catch (failure) {
      setFormError(describe(failure));
    } finally {
      setSaving(false);
    }
  };

  const copyAddress = (value: string) => {
    void navigator.clipboard
      .writeText(value)
      .then(() => toast.success(t("servers.forward.copied")))
      .catch(() => toast.error(t("servers.forward.copyFailed")));
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-border flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="text-foreground text-xs font-medium">{t("servers.forward.heading")}</p>
          <p className="text-muted-foreground text-xs">{t("servers.forward.description")}</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => openAdd("local")}>
          <Plus />
          {t("servers.forward.add")}
        </Button>
      </div>

      {!connected && (
        <div className="border-border bg-muted/30 text-muted-foreground flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-xs">
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
          {t("servers.forward.disconnectedHint")}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto p-3">
        {loading ? (
          <div className="text-muted-foreground flex items-center justify-center gap-2 py-10 text-xs">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            {t("servers.forward.loading")}
          </div>
        ) : loadError ? (
          <div className="text-muted-foreground flex flex-col items-center gap-2 py-10 text-xs">
            <span className="text-foreground">{loadError}</span>
            <Button variant="ghost" size="sm" onClick={() => void load()}>
              {t("servers.action.retry")}
            </Button>
          </div>
        ) : rules.length === 0 ? (
          <div className="text-muted-foreground flex flex-col items-center gap-2 py-10 text-center text-xs">
            <ArrowLeftRight className="size-6" aria-hidden />
            <p className="max-w-md">{t("servers.forward.empty")}</p>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {rules.map((rule) => {
              const actual = rule.actualBindPort;
              const listening = rule.bindPort ?? actual;
              const localKind = rule.kind === "local";
              const localValue = localKind
                ? hostPort(rule.bindHost, actual ?? listening ?? rule.targetPort)
                : hostPort(rule.targetHost, rule.targetPort);
              const remoteValue = localKind
                ? hostPort(rule.targetHost, rule.targetPort)
                : hostPort(rule.bindHost, actual ?? listening ?? "auto");
              const running = rule.status === "running";
              const failed = rule.status === "failed";
              const browserUrl = localKind
                ? `http://${hostPort(rule.targetHost, rule.targetPort)}`
                : null;
              return (
                <div
                  key={rule.id}
                  className="border-border bg-card text-card-foreground flex flex-col gap-2 rounded-md border p-3"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        running
                          ? "bg-emerald-500"
                          : failed
                            ? "bg-red-600 dark:bg-red-400"
                            : rule.enabled
                              ? "bg-amber-500"
                              : "bg-muted-foreground/50"
                      )}
                      aria-hidden
                    />
                    <span className="text-xs font-medium">
                      {t(`servers.forward.status.${rule.status}`)}
                    </span>
                    <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[10px] font-medium">
                      {t(`servers.forward.kind.${rule.kind}`)}
                    </span>
                    {rule.mode === "auto" && (
                      <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[10px] font-medium">
                        {t("servers.forward.autoBadge")}
                      </span>
                    )}
                    {rule.persisted && (
                      <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[10px] font-medium">
                        {t("servers.forward.persistedBadge")}
                      </span>
                    )}
                    {!running && rule.enabled && !failed && (
                      <span className="text-muted-foreground text-[10px]">
                        {t("servers.forward.labels.waitConnect")}
                      </span>
                    )}

                    <div className="ml-auto flex flex-wrap items-center gap-1">
                      {browserUrl && (
                        <Button
                          variant="ghost"
                          size="sm"
                          title={t("servers.forward.action.openInBrowser")}
                          onClick={() => onOpenInBrowser(browserUrl)}
                        >
                          <Globe />
                          {t("servers.forward.action.openInBrowser")}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        disabled={busyId === rule.id}
                        title={
                          rule.enabled
                            ? t("servers.forward.action.stop")
                            : t("servers.forward.action.start")
                        }
                        aria-label={
                          rule.enabled
                            ? t("servers.forward.action.stop")
                            : t("servers.forward.action.start")
                        }
                        onClick={() =>
                          void run(rule.id, () =>
                            rule.enabled ? serverForwardStop(rule.id) : serverForwardStart(rule.id)
                          )
                        }
                      >
                        {rule.enabled ? (
                          <Square className="size-3" aria-hidden />
                        ) : (
                          <Play className="size-3" aria-hidden />
                        )}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        disabled={busyId === rule.id}
                        title={
                          rule.persisted
                            ? t("servers.forward.action.unpersist")
                            : t("servers.forward.action.persist")
                        }
                        aria-label={
                          rule.persisted
                            ? t("servers.forward.action.unpersist")
                            : t("servers.forward.action.persist")
                        }
                        onClick={() =>
                          void run(rule.id, () =>
                            serverForwardSetPersisted(rule.id, !rule.persisted)
                          )
                        }
                      >
                        {rule.persisted ? (
                          <PinOff className="size-3" aria-hidden />
                        ) : (
                          <Pin className="size-3" aria-hidden />
                        )}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        disabled={busyId === rule.id}
                        title={t("servers.forward.action.edit")}
                        aria-label={t("servers.forward.action.edit")}
                        onClick={() => openEdit(rule)}
                      >
                        <Pencil className="size-3" aria-hidden />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        disabled={busyId === rule.id}
                        title={t("servers.forward.action.remove")}
                        aria-label={t("servers.forward.action.remove")}
                        onClick={() => void run(rule.id, () => serverForwardRemove(rule.id))}
                      >
                        <Trash2 className="size-3" aria-hidden />
                      </Button>
                    </div>
                  </div>

                  <div className="grid gap-1.5 text-xs sm:grid-cols-2">
                    <div className="bg-muted/40 flex items-center gap-2 rounded px-2 py-1">
                      <span className="text-muted-foreground shrink-0">
                        {localKind
                          ? t("servers.forward.labels.localAddress")
                          : t("servers.forward.labels.localTarget")}
                      </span>
                      <code className="min-w-0 flex-1 truncate font-mono">{localValue}</code>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        title={t("servers.forward.action.copy")}
                        aria-label={t("servers.forward.action.copy")}
                        onClick={() => copyAddress(localValue)}
                      >
                        <Copy className="size-3" aria-hidden />
                      </Button>
                    </div>
                    <div className="bg-muted/40 flex items-center gap-2 rounded px-2 py-1">
                      <span className="text-muted-foreground shrink-0">
                        {localKind
                          ? t("servers.forward.labels.remoteAddress")
                          : t("servers.forward.labels.serverListen")}
                      </span>
                      <code className="min-w-0 flex-1 truncate font-mono">{remoteValue}</code>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        title={t("servers.forward.action.copy")}
                        aria-label={t("servers.forward.action.copy")}
                        onClick={() => copyAddress(remoteValue)}
                      >
                        <Copy className="size-3" aria-hidden />
                      </Button>
                    </div>
                  </div>

                  {localKind &&
                    actual !== null &&
                    (rule.bindPort !== null
                      ? rule.bindPort !== actual
                      : actual !== rule.targetPort) && (
                      <p className="text-muted-foreground text-[11px]">
                        {t("servers.forward.portFallback", {
                          requested: rule.bindPort ?? rule.targetPort,
                          actual,
                        })}
                      </p>
                    )}

                  {rule.error && (
                    <p className="text-destructive flex items-start gap-1.5 text-xs">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                      <span className="min-w-0 break-words">{rule.error}</span>
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {editing ? t("servers.forward.editTitle") : t("servers.forward.addTitle")}
            </DialogTitle>
            <DialogDescription>{t(`servers.forward.kindHint.${form.kind}`)}</DialogDescription>
          </DialogHeader>

          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void saveRule();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="forward-kind">{t("servers.forward.field.kind")}</Label>
              <Select
                value={form.kind}
                onValueChange={(value) =>
                  setForm((prev) => ({ ...prev, kind: value as ForwardKind }))
                }
              >
                <SelectTrigger id="forward-kind" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="local">{t("servers.forward.kind.local")}</SelectItem>
                  <SelectItem value="remote">{t("servers.forward.kind.remote")}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {form.kind === "local" ? (
              <>
                <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
                  <div className="grid gap-1.5">
                    <Label htmlFor="forward-target-host">
                      {t("servers.forward.field.remoteHost")}
                    </Label>
                    <Input
                      id="forward-target-host"
                      value={form.targetHost}
                      onChange={(event) =>
                        setForm((prev) => ({ ...prev, targetHost: event.target.value }))
                      }
                      placeholder="127.0.0.1"
                      spellCheck={false}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="forward-target-port">
                      {t("servers.forward.field.remotePort")}
                    </Label>
                    <Input
                      id="forward-target-port"
                      value={form.targetPort}
                      onChange={(event) =>
                        setForm((prev) => ({ ...prev, targetPort: event.target.value }))
                      }
                      placeholder="8080"
                      inputMode="numeric"
                    />
                  </div>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="forward-bind-port">{t("servers.forward.field.localPort")}</Label>
                  <Input
                    id="forward-bind-port"
                    value={form.bindPort}
                    onChange={(event) =>
                      setForm((prev) => ({ ...prev, bindPort: event.target.value }))
                    }
                    placeholder="8080"
                    inputMode="numeric"
                  />
                  <p className="text-muted-foreground text-xs">
                    {t("servers.forward.field.localPortAuto")}
                  </p>
                </div>
              </>
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
                  <div className="grid gap-1.5">
                    <Label htmlFor="forward-bind-host">
                      {t("servers.forward.field.serverHost")}
                    </Label>
                    <Input
                      id="forward-bind-host"
                      value={form.bindHost}
                      onChange={(event) =>
                        setForm((prev) => ({ ...prev, bindHost: event.target.value }))
                      }
                      placeholder="127.0.0.1"
                      spellCheck={false}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="forward-bind-port">
                      {t("servers.forward.field.serverPort")}
                    </Label>
                    <Input
                      id="forward-bind-port"
                      value={form.bindPort}
                      onChange={(event) =>
                        setForm((prev) => ({ ...prev, bindPort: event.target.value }))
                      }
                      placeholder="9000"
                      inputMode="numeric"
                    />
                  </div>
                </div>
                <p className="text-muted-foreground text-xs">
                  {t("servers.forward.field.serverPortAuto")}
                </p>
                <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
                  <div className="grid gap-1.5">
                    <Label htmlFor="forward-target-host">
                      {t("servers.forward.field.targetHost")}
                    </Label>
                    <Input
                      id="forward-target-host"
                      value={form.targetHost}
                      onChange={(event) =>
                        setForm((prev) => ({ ...prev, targetHost: event.target.value }))
                      }
                      placeholder="127.0.0.1"
                      spellCheck={false}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="forward-target-port">
                      {t("servers.forward.field.targetPort")}
                    </Label>
                    <Input
                      id="forward-target-port"
                      value={form.targetPort}
                      onChange={(event) =>
                        setForm((prev) => ({ ...prev, targetPort: event.target.value }))
                      }
                      placeholder="3000"
                      inputMode="numeric"
                    />
                  </div>
                </div>
              </>
            )}

            <label className="flex items-start gap-2 text-xs">
              <Checkbox
                checked={form.persist}
                onCheckedChange={(checked) =>
                  setForm((prev) => ({ ...prev, persist: checked === true }))
                }
              />
              <span className="grid gap-0.5">
                <span className="text-foreground">{t("servers.forward.field.persist")}</span>
                <span className="text-muted-foreground">
                  {t("servers.forward.field.persistHint")}
                </span>
              </span>
            </label>

            {formError && (
              <p role="alert" className="text-destructive text-xs">
                {formError}
              </p>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                disabled={saving}
                onClick={() => setDialogOpen(false)}
              >
                {t("servers.forward.field.cancel")}
              </Button>
              <Button type="submit" disabled={saving}>
                {saving && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
                {t("servers.forward.field.save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
