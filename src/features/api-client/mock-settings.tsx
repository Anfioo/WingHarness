import { useEffect, useRef, useState } from "react";
import { Check, Copy, Settings2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/overlays";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  apiMockConfigure,
  apiMockStart,
  apiMockStatus,
  apiMockStop,
} from "@/commands/services/api-client";
import { useApiClient } from "@/features/api-client/store";
import type { MockConfig } from "@/lib/api-core/types";
import { cn } from "@/lib/utils";

/** Best-effort message from a thrown Tauri command error (usually a string). */
function messageOf(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

/** Parse the port field; an empty field means `0` (let the OS assign one). */
function parsePort(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return 0;
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0 || value > 65535) return null;
  return value;
}

/**
 * Top-bar entry and settings dialog for the local Mock server: the toggle,
 * port (0 = auto-assign), path prefix, start/stop controls and the live status
 * reported by the engine. The workspace snapshot is pushed to the running
 * server whenever the saved revision changes, so the Mock data follows saves.
 */
export function MockSettings() {
  const { t } = useTranslation("translation", { keyPrefix: "apiClient.mock" });
  const { t: tCommon } = useTranslation("translation", { keyPrefix: "apiClient.common" });
  const mockStatus = useApiClient((state) => state.mockStatus);
  const mockConfig = useApiClient((state) => state.mockConfig);
  const setMockStatus = useApiClient((state) => state.setMockStatus);
  const setMockConfig = useApiClient((state) => state.setMockConfig);
  const tree = useApiClient((state) => state.tree);

  const [open, setOpen] = useState(false);
  const [portText, setPortText] = useState(() => String(mockConfig.port));
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  const configuredRef = useRef<string | null>(null);

  const port = parsePort(portText);
  const portInvalid = port === null;

  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    },
    []
  );

  // Pull the engine's current status on mount and whenever the dialog opens.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const status = await apiMockStatus();
        if (!cancelled) setMockStatus(status);
      } catch (error) {
        if (!cancelled) setActionError(messageOf(error));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, setMockStatus]);

  // Push the latest saved workspace snapshot to the running server.
  const treeKey = tree ? `${tree.id}:${tree.revision}` : null;
  useEffect(() => {
    if (!tree || !treeKey || !mockStatus.running) {
      configuredRef.current = null;
      return;
    }
    if (configuredRef.current === treeKey) return;
    configuredRef.current = treeKey;
    let cancelled = false;
    void (async () => {
      try {
        const status = await apiMockConfigure(tree);
        if (!cancelled) setMockStatus(status);
      } catch (error) {
        configuredRef.current = null;
        if (!cancelled) toast.error(t("configureFailed", { message: messageOf(error) }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tree, treeKey, mockStatus.running, setMockStatus, t]);

  const handleStop = async () => {
    setBusy(true);
    setActionError(null);
    try {
      const status = await apiMockStop();
      setMockStatus(status);
      configuredRef.current = null;
      if (status.error) {
        setActionError(status.error);
        toast.error(t("stopFailed", { message: status.error }));
      }
    } catch (error) {
      const message = messageOf(error);
      setActionError(message);
      toast.error(t("stopFailed", { message }));
    } finally {
      setBusy(false);
    }
  };

  const handleStart = async () => {
    if (port === null) return;
    const config: MockConfig = {
      ...mockConfig,
      enabled: true,
      port,
      basePath: mockConfig.basePath.trim(),
    };
    setMockConfig(config);
    setBusy(true);
    setActionError(null);
    configuredRef.current = null;
    try {
      const status = await apiMockStart(config);
      setMockStatus(status);
      if (status.error) {
        setActionError(status.error);
        toast.error(t("startFailed", { message: status.error }));
      }
    } catch (error) {
      const message = messageOf(error);
      setActionError(message);
      toast.error(t("startFailed", { message }));
    } finally {
      setBusy(false);
    }
  };

  const handleEnabledChange = (checked: boolean) => {
    setMockConfig({ ...mockConfig, enabled: checked });
    // Turning the switch off stops a running server so it cannot linger on.
    if (!checked && mockStatus.running) void handleStop();
  };

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(mockStatus.url);
      setCopied(true);
      toast.success(tCommon("actions.copied"));
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error(tCommon("actions.error"));
    }
  };

  const visibleError = actionError ?? mockStatus.error;

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="text-muted-foreground hover:text-foreground gap-1.5 text-[11px] font-normal"
        aria-label={t("settings")}
        title={t("settings")}
        onClick={() => setOpen(true)}
      >
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            mockStatus.running ? "bg-emerald-500" : "bg-muted-foreground/50"
          )}
        />
        <span>{mockStatus.running ? t("statusRunning") : t("statusStopped")}</span>
        <Settings2 className="size-3.5 shrink-0" aria-hidden />
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
          </DialogHeader>

          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-2 rounded-md border p-3 text-xs">
              <span
                aria-hidden
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  mockStatus.running ? "bg-emerald-500" : "bg-muted-foreground/50"
                )}
              />
              <span className="shrink-0 font-medium">
                {mockStatus.running ? t("statusRunning") : t("statusStopped")}
              </span>
              {mockStatus.running && mockStatus.url ? (
                <div className="flex min-w-0 flex-1 items-center justify-end gap-1">
                  <span className="text-muted-foreground shrink-0 text-[11px]">{t("url")}</span>
                  <code className="bg-muted min-w-0 truncate rounded px-1.5 py-0.5 font-mono text-[11px]">
                    {mockStatus.url}
                  </code>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground shrink-0"
                    aria-label={t("copyUrl")}
                    title={t("copyUrl")}
                    onClick={() => void handleCopyUrl()}
                  >
                    {copied ? <Check /> : <Copy />}
                  </Button>
                </div>
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="api-mock-enabled" className="text-xs font-medium">
                {t("enable")}
              </Label>
              <Switch
                id="api-mock-enabled"
                checked={mockConfig.enabled}
                disabled={busy}
                onCheckedChange={handleEnabledChange}
              />
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor="api-mock-port" className="text-xs font-medium">
                {t("port")}
              </Label>
              <Input
                id="api-mock-port"
                inputMode="numeric"
                autoComplete="off"
                value={portText}
                disabled={busy}
                placeholder={t("portPlaceholder")}
                aria-invalid={portInvalid || undefined}
                aria-describedby={portInvalid ? "api-mock-port-error" : "api-mock-port-hint"}
                className="h-8 text-xs"
                onChange={(event) => {
                  const raw = event.target.value;
                  setPortText(raw);
                  const parsed = parsePort(raw);
                  if (parsed !== null) setMockConfig({ ...mockConfig, port: parsed });
                }}
              />
              {portInvalid ? (
                <p id="api-mock-port-error" role="alert" className="text-destructive text-[11px]">
                  {t("portInvalid")}
                </p>
              ) : (
                <p id="api-mock-port-hint" className="text-muted-foreground text-[11px]">
                  {t("portHint")}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor="api-mock-base-path" className="text-xs font-medium">
                {t("basePath")}
              </Label>
              <Input
                id="api-mock-base-path"
                spellCheck={false}
                autoComplete="off"
                value={mockConfig.basePath}
                disabled={busy}
                placeholder={t("basePathPlaceholder")}
                className="h-8 text-xs"
                onChange={(event) => setMockConfig({ ...mockConfig, basePath: event.target.value })}
              />
            </div>

            {visibleError ? (
              <p role="alert" className="text-destructive text-[11px] break-words">
                {visibleError}
              </p>
            ) : null}

            <div className="flex justify-end gap-2">
              {mockStatus.running ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void handleStop()}
                >
                  {t("stop")}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || portInvalid || !mockConfig.enabled}
                  onClick={() => void handleStart()}
                >
                  {t("start")}
                </Button>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default MockSettings;
