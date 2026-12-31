import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, Copy, Loader2, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  mcphubCreateToken,
  mcphubListServers,
  mcphubListTokens,
  mcphubRevokeToken,
  mcphubUpdateToken,
  type ServerView,
  type TokenView,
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { navigateApp } from "@/lib/router";
import { InlineError } from "./ui-bits";

function maskToken(token: string) {
  if (token.length <= 12) return token;
  return `${token.slice(0, 10)}…${token.slice(-4)}`;
}

function formatTime(ts: number) {
  return new Date(ts).toLocaleString();
}

export function TokensTab() {
  const { t } = useAppTranslation();
  const [tokens, setTokens] = useState<TokenView[]>([]);
  const [servers, setServers] = useState<ServerView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [tokensError, setTokensError] = useState(false);
  const [serversError, setServersError] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [allowed, setAllowed] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [revoking, setRevoking] = useState<TokenView | null>(null);
  const [revokingBusy, setRevokingBusy] = useState(false);

  const [editing, setEditing] = useState<TokenView | null>(null);
  const [editName, setEditName] = useState("");
  const [editNameError, setEditNameError] = useState<string | null>(null);
  const [editAllowed, setEditAllowed] = useState<Record<string, boolean>>({});
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const editNameInputRef = useRef<HTMLInputElement>(null);
  const editSavingRef = useRef(false);

  const createButtonRef = useRef<HTMLButtonElement>(null);
  const copyButtonRef = useRef<HTMLButtonElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const savingRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    const [tokensResult, serversResult] = await Promise.allSettled([
      mcphubListTokens(),
      mcphubListServers(),
    ]);
    if (tokensResult.status === "fulfilled") {
      setTokens(tokensResult.value);
      setTokensError(false);
    } else {
      console.error("mcphub list tokens:", tokensResult.reason);
      setTokensError(true);
    }
    if (serversResult.status === "fulfilled") {
      setServers(serversResult.value);
      setServersError(false);
    } else {
      console.error("mcphub list servers:", serversResult.reason);
      setServersError(true);
    }
    setLoading(false);
    setLoaded(true);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!createdToken) return;
    const frame = window.requestAnimationFrame(() => copyButtonRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [createdToken]);

  const openCreate = () => {
    if (serversError) return;
    setName("");
    setNameError(null);
    setCreateError(null);
    setAllowed({});
    setCreatedToken(null);
    setCopied(false);
    setCreateOpen(true);
  };

  const handleCreateOpenChange = (open: boolean) => {
    if (open) {
      setCreateOpen(true);
      return;
    }
    if (saving) return;
    setCreateOpen(false);
    setCreatedToken(null);
    setCopied(false);
    setCreateError(null);
    setNameError(null);
    window.requestAnimationFrame(() => createButtonRef.current?.focus());
  };

  const handleCreate = async () => {
    if (savingRef.current || serversError) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError(t("mcphub.tokens.nameRequired"));
      nameInputRef.current?.focus();
      return;
    }
    setNameError(null);
    setCreateError(null);
    savingRef.current = true;
    setSaving(true);
    try {
      const allowedServers = Object.entries(allowed)
        .filter(([, on]) => on)
        .map(([s]) => s);
      const result = await mcphubCreateToken({
        name: trimmed,
        allowedServers: allowedServers.length ? allowedServers : undefined,
      });
      setCreatedToken(result.token);
      setCopied(false);
      // Refresh the list in the background; a list failure is not a create failure.
      void load();
    } catch (error) {
      console.error("mcphub create token:", error);
      setCreateError(t("mcphub.tokens.createFailed"));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    if (!createdToken) return;
    try {
      await navigator.clipboard.writeText(createdToken);
      setCopied(true);
      toast.success(t("mcphub.tokens.copied"));
    } catch (error) {
      console.error("copy token:", error);
      toast.error(t("mcphub.tokens.copyFailed"));
    }
  };

  const handleRevoke = async () => {
    if (!revoking || revokingBusy) return;
    setRevokingBusy(true);
    try {
      await mcphubRevokeToken(revoking.token);
      toast.success(t("mcphub.tokens.revoked", { name: revoking.name }));
      setRevoking(null);
      await load();
    } catch (error) {
      console.error("mcphub revoke token:", error);
      toast.error(t("mcphub.tokens.revokeFailed"));
    } finally {
      setRevokingBusy(false);
    }
  };

  const openEdit = (token: TokenView) => {
    setEditing(token);
    setEditName(token.name);
    setEditNameError(null);
    setEditError(null);
    const allowedNames = token.allowedServers ?? [];
    const nextAllowed: Record<string, boolean> = {};
    for (const name of new Set([...servers.map((s) => s.name), ...allowedNames])) {
      nextAllowed[name] = allowedNames.includes(name);
    }
    setEditAllowed(nextAllowed);
  };

  const handleEditOpenChange = (open: boolean) => {
    if (open) return;
    if (editSaving) return;
    setEditing(null);
    setEditNameError(null);
    setEditError(null);
  };

  const handleEdit = async () => {
    if (!editing || editSavingRef.current || serversError) return;
    const trimmed = editName.trim();
    if (!trimmed) {
      setEditNameError(t("mcphub.tokens.nameRequired"));
      editNameInputRef.current?.focus();
      return;
    }
    setEditNameError(null);
    setEditError(null);
    editSavingRef.current = true;
    setEditSaving(true);
    try {
      const allowedServers = Object.entries(editAllowed)
        .filter(([, on]) => on)
        .map(([s]) => s);
      await mcphubUpdateToken({
        token: editing.token,
        name: trimmed,
        allowedServers: allowedServers.length ? allowedServers : null,
      });
      toast.success(t("mcphub.tokens.updated", { name: trimmed }));
      setEditing(null);
      await load();
    } catch (error) {
      console.error("mcphub update token:", error);
      setEditError(t("mcphub.tokens.updateFailed"));
    } finally {
      editSavingRef.current = false;
      setEditSaving(false);
    }
  };

  const createDisabled = serversError || (!loaded && loading);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-sm tabular-nums">{tokens.length}</p>
        <Button
          ref={createButtonRef}
          size="sm"
          onClick={openCreate}
          disabled={createDisabled}
          title={serversError ? t("mcphub.tokens.scopeUnavailable") : undefined}
          aria-describedby={serversError ? "mcphub-tokens-scope-error" : undefined}
        >
          <Plus className="size-4" />
          {t("mcphub.tokens.add")}
        </Button>
      </div>

      {!loaded && loading ? (
        <div className="flex h-32 items-center justify-center gap-2 text-sm">
          <Loader2 className="size-4 animate-spin" />
          {t("mcphub.loading")}
        </div>
      ) : tokensError && tokens.length === 0 ? (
        <InlineError
          message={t("mcphub.tokens.loadFailed")}
          onRetry={() => void load()}
          retrying={loading}
        />
      ) : (
        <>
          {tokensError && (
            <InlineError
              message={t("mcphub.tokens.loadFailed")}
              detail={t("mcphub.staleHint")}
              onRetry={() => void load()}
              retrying={loading}
            />
          )}
          {!tokensError && serversError && (
            <InlineError
              id="mcphub-tokens-scope-error"
              message={t("mcphub.servers.loadFailed")}
              detail={t("mcphub.tokens.scopeUnavailable")}
              onRetry={() => void load()}
              retrying={loading}
            />
          )}
          {tokens.length === 0 ? (
            <div className="border-border/60 rounded-lg border border-dashed p-8 text-center text-sm">
              <p className="text-muted-foreground">{t("mcphub.tokens.empty")}</p>
            </div>
          ) : (
            <div className="border-border overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[680px] text-sm">
                <thead>
                  <tr className="bg-muted/60 text-muted-foreground border-b text-left text-xs">
                    <th className="px-3 py-2 font-medium">{t("mcphub.tokens.colToken")}</th>
                    <th className="px-3 py-2 font-medium">{t("mcphub.tokens.colName")}</th>
                    <th className="px-3 py-2 font-medium">{t("mcphub.tokens.colAllowed")}</th>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">
                      {t("mcphub.tokens.colCreatedAt")}
                    </th>
                    <th className="w-16 px-3 py-2 text-right font-medium">
                      {t("mcphub.tokens.colActions")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {tokens.map((token) => {
                    const revokeLabel = t("mcphub.tokens.revokeNamed", { name: token.name });
                    return (
                      <tr
                        key={token.token}
                        className="hover:bg-muted/40 focus-within:bg-muted/40 border-b last:border-b-0"
                      >
                        <td className="px-3 py-2">
                          <code className="bg-muted inline-block rounded px-1.5 py-0.5 font-mono text-xs whitespace-nowrap">
                            {maskToken(token.token)}
                          </code>
                        </td>
                        <td className="px-3 py-2 font-medium break-words">{token.name}</td>
                        <td className="px-3 py-2 text-xs break-words">
                          {token.allowedServers != null
                            ? token.allowedServers.join(", ") || "[]"
                            : t("mcphub.tokens.allServers")}
                        </td>
                        <td className="px-3 py-2 text-xs whitespace-nowrap tabular-nums">
                          {formatTime(token.createdAt)}
                        </td>
                        <td className="w-32 px-3 py-2">
                          <div className="flex justify-end gap-1">
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  onClick={() => openEdit(token)}
                                  disabled={serversError}
                                  aria-label={t("mcphub.tokens.editNamed", { name: token.name })}
                                  className="focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
                                >
                                  <Pencil className="size-3.5" aria-hidden />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>{t("mcphub.tokens.edit")}</TooltipContent>
                            </Tooltip>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  onClick={() =>
                                    navigateApp("/ai-config?tab=install&source=builtin")
                                  }
                                  aria-label={t("mcphub.tokens.installAiLabel", {
                                    name: token.name,
                                  })}
                                  className="focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
                                >
                                  <Sparkles className="size-3.5" aria-hidden />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>{t("mcphub.tokens.installAi")}</TooltipContent>
                            </Tooltip>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  onClick={() => setRevoking(token)}
                                  aria-label={revokeLabel}
                                  className="focus-visible:outline-foreground text-red-600 hover:text-red-700 focus-visible:outline-2 focus-visible:outline-offset-2 dark:text-red-400 dark:hover:text-red-300"
                                >
                                  <Trash2 className="size-3.5" aria-hidden />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>{revokeLabel}</TooltipContent>
                            </Tooltip>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* Create dialog */}
      <Dialog open={createOpen} onOpenChange={handleCreateOpenChange}>
        <DialogContent className="flex max-h-[85vh] flex-col" showCloseButton={!saving}>
          {createdToken ? (
            <>
              <DialogHeader className="shrink-0">
                <DialogTitle>{t("mcphub.tokens.createdTitle")}</DialogTitle>
                <DialogDescription>{t("mcphub.tokens.createdHint")}</DialogDescription>
              </DialogHeader>
              <div className="min-h-0 flex-1 overflow-y-auto">
                <div className="bg-muted rounded-md p-3">
                  <code className="font-mono text-xs break-all select-all">{createdToken}</code>
                </div>
              </div>
              <DialogFooter className="shrink-0">
                <Button
                  ref={copyButtonRef}
                  variant="outline"
                  onClick={() => void handleCopy()}
                  className="focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
                >
                  {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                  {t("mcphub.tokens.copy")}
                </Button>
                <Button onClick={() => handleCreateOpenChange(false)}>
                  {t("mcphub.tokens.done")}
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader className="shrink-0">
                <DialogTitle>{t("mcphub.tokens.dialogTitle")}</DialogTitle>
                <DialogDescription>{t("mcphub.tokens.dialogDesc")}</DialogDescription>
              </DialogHeader>
              <div className="flex min-h-0 flex-1 flex-col gap-3">
                <div className="flex shrink-0 flex-col gap-1.5 text-sm">
                  <Label htmlFor="mcphub-token-name" className="text-muted-foreground font-normal">
                    {t("mcphub.tokens.fieldName")}
                  </Label>
                  <Input
                    id="mcphub-token-name"
                    ref={nameInputRef}
                    value={name}
                    aria-invalid={nameError ? true : undefined}
                    aria-describedby={nameError ? "mcphub-token-name-error" : undefined}
                    onChange={(e) => {
                      setName(e.target.value);
                      if (nameError) setNameError(null);
                      if (createError) setCreateError(null);
                    }}
                    placeholder={t("mcphub.tokens.fieldNamePlaceholder")}
                  />
                  {nameError && (
                    <p
                      id="mcphub-token-name-error"
                      role="alert"
                      className="text-foreground flex items-center gap-1 text-xs"
                    >
                      <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                      {nameError}
                    </p>
                  )}
                </div>
                <div className="flex min-h-0 flex-1 flex-col gap-1 text-sm">
                  <span id="mcphub-token-servers-label" className="text-muted-foreground shrink-0">
                    {t("mcphub.tokens.fieldAllowed")}
                  </span>
                  <div
                    role="group"
                    aria-labelledby="mcphub-token-servers-label"
                    className="border-border min-h-0 flex-1 overflow-y-auto rounded-md border p-2"
                  >
                    {servers.length === 0 ? (
                      <p className="text-muted-foreground text-xs">
                        {t("mcphub.tokens.allServers")}
                      </p>
                    ) : (
                      <div className="flex flex-col gap-1">
                        {servers.map((s) => (
                          <label key={s.name} className="flex items-center gap-2 text-sm">
                            <input
                              type="checkbox"
                              className="focus-visible:outline-foreground size-4 shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2"
                              checked={!!allowed[s.name]}
                              onChange={(e) => {
                                setAllowed((a) => ({ ...a, [s.name]: e.target.checked }));
                                if (createError) setCreateError(null);
                              }}
                            />
                            <span className="min-w-0 break-words">{s.name}</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
              {createError && (
                <p
                  role="alert"
                  className="text-foreground flex shrink-0 items-center gap-1 text-xs"
                >
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                  {createError}
                </p>
              )}
              {serversError && (
                <p
                  role="alert"
                  className="text-foreground flex shrink-0 items-center gap-1 text-xs"
                >
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                  {t("mcphub.tokens.scopeUnavailable")}
                </p>
              )}
              <DialogFooter className="shrink-0">
                <Button
                  variant="outline"
                  onClick={() => handleCreateOpenChange(false)}
                  disabled={saving}
                >
                  {t("mcphub.tokens.cancel")}
                </Button>
                <Button onClick={() => void handleCreate()} disabled={saving || serversError}>
                  {saving ? <Loader2 className="size-4 animate-spin" /> : null}
                  {t("mcphub.tokens.submit")}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Edit dialog */}
      <Dialog open={!!editing} onOpenChange={handleEditOpenChange}>
        <DialogContent className="flex max-h-[85vh] flex-col" showCloseButton={!editSaving}>
          <DialogHeader className="shrink-0">
            <DialogTitle>{t("mcphub.tokens.edit")}</DialogTitle>
            <DialogDescription>{t("mcphub.tokens.editDesc")}</DialogDescription>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <div className="flex shrink-0 flex-col gap-1.5 text-sm">
              <Label htmlFor="mcphub-token-edit-name" className="text-muted-foreground font-normal">
                {t("mcphub.tokens.fieldName")}
              </Label>
              <Input
                id="mcphub-token-edit-name"
                ref={editNameInputRef}
                value={editName}
                aria-invalid={editNameError ? true : undefined}
                aria-describedby={editNameError ? "mcphub-token-edit-name-error" : undefined}
                onChange={(e) => {
                  setEditName(e.target.value);
                  if (editNameError) setEditNameError(null);
                  if (editError) setEditError(null);
                }}
                placeholder={t("mcphub.tokens.fieldNamePlaceholder")}
              />
              {editNameError && (
                <p
                  id="mcphub-token-edit-name-error"
                  role="alert"
                  className="text-foreground flex items-center gap-1 text-xs"
                >
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                  {editNameError}
                </p>
              )}
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-1 text-sm">
              <span id="mcphub-token-edit-servers-label" className="text-muted-foreground shrink-0">
                {t("mcphub.tokens.fieldAllowed")}
              </span>
              <div
                role="group"
                aria-labelledby="mcphub-token-edit-servers-label"
                className="border-border min-h-0 flex-1 overflow-y-auto rounded-md border p-2"
              >
                {Object.keys(editAllowed).length === 0 ? (
                  <p className="text-muted-foreground text-xs">{t("mcphub.tokens.allServers")}</p>
                ) : (
                  <div className="flex flex-col gap-1">
                    {Object.entries(editAllowed).map(([serverName, on]) => (
                      <label key={serverName} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          className="focus-visible:outline-foreground size-4 shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2"
                          checked={on}
                          onChange={(e) => {
                            setEditAllowed((previous) => ({
                              ...previous,
                              [serverName]: e.target.checked,
                            }));
                            if (editError) setEditError(null);
                          }}
                        />
                        <span className="min-w-0 break-words">{serverName}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
          {editError && (
            <p role="alert" className="text-foreground flex shrink-0 items-center gap-1 text-xs">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
              {editError}
            </p>
          )}
          {serversError && (
            <p role="alert" className="text-foreground flex shrink-0 items-center gap-1 text-xs">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
              {t("mcphub.tokens.scopeUnavailable")}
            </p>
          )}
          <DialogFooter className="shrink-0">
            <Button
              variant="outline"
              onClick={() => handleEditOpenChange(false)}
              disabled={editSaving}
            >
              {t("mcphub.tokens.cancel")}
            </Button>
            <Button onClick={() => void handleEdit()} disabled={editSaving || serversError}>
              {editSaving ? <Loader2 className="size-4 animate-spin" /> : null}
              {t("mcphub.tokens.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Revoke confirm */}
      <Dialog
        open={!!revoking}
        onOpenChange={(open) => {
          if (!open && !revokingBusy) setRevoking(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("mcphub.tokens.revoke")}</DialogTitle>
            <DialogDescription>
              {t("mcphub.tokens.revokeConfirm", { name: revoking?.name ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRevoking(null)} disabled={revokingBusy}>
              {t("mcphub.tokens.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleRevoke()}
              disabled={revokingBusy}
            >
              {revokingBusy ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Trash2 className="size-4" />
              )}
              {t("mcphub.tokens.revoke")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
