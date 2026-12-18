import { useEffect, useRef, useState, type FormEvent } from "react";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { AlertCircle, Eye, EyeOff, FolderOpen, KeyRound, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { apiReadTextFile } from "@/commands/services/api-client";
import {
  serverProfileCreate,
  serverProfileUpdate,
  serverSecretClear,
} from "@/commands/services/servers";
import type {
  AuthKind,
  SecretKind,
  ServerProfile,
  ServerProfileInput,
} from "@/commands/services/servers/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { VaultEntryBadge } from "@/components/vault/vault-entry-badge";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { isVaultLocked, withVaultUnlock } from "@/hooks/use-vault-unlock";
import { errorText, serverErrorCodeKey } from "@/lib/servers/format";
import { openVaultWindow } from "@/lib/vault-window";

const DEFAULT_PORT = 22;

type SecretField = SecretKind | "privateKey";

type FieldName = "name" | "host" | "port" | "username" | "privateKey" | "password";

type FieldErrors = Partial<Record<FieldName, string>>;

export type ServerFormDialogProps = {
  open: boolean;
  /** `null` creates a new profile; a profile edits that one in place. */
  profile: ServerProfile | null;
  onOpenChange: (open: boolean) => void;
  /** Called after the profile was saved. */
  onSaved: (profile: ServerProfile) => void;
  /** Called after a stored secret was cleared, so the caller can reload. */
  onCleared?: () => void;
};

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-foreground flex items-start gap-1.5 text-xs">
      <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">{message}</span>
    </p>
  );
}

/**
 * Create / edit dialog for a server profile.
 *
 * Credentials are write-only: the vault holds them and the form only ever
 * learns whether one exists (`hasPassword`, `hasPrivateKey`, `hasPassphrase`).
 * Editing starts with empty secret fields, an empty value keeps the stored
 * secret, and a typed value replaces it. The password and passphrase can be
 * removed with `serverSecretClear`; a private key is removed by saving an empty
 * field, because `serverSecretClear` has no key kind.
 */
export function ServerFormDialog({
  open,
  profile,
  onOpenChange,
  onSaved,
  onCleared,
}: ServerFormDialogProps) {
  const { t } = useAppTranslation();

  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState(String(DEFAULT_PORT));
  const [username, setUsername] = useState("");
  const [authKind, setAuthKind] = useState<AuthKind>("password");
  const [privateKey, setPrivateKey] = useState("");
  const [password, setPassword] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [cleared, setCleared] = useState<Record<SecretField, boolean>>({
    password: false,
    passphrase: false,
    privateKey: false,
  });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  // Move focus to the first invalid field after a failed submit.
  useEffect(() => {
    if (Object.keys(errors).length === 0) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors]);

  // Reset only when the dialog opens for a profile: a parent refresh while the
  // dialog stands must not wipe what the user is typing. Secret fields always
  // start empty; the vault never hands their values to this form.
  useEffect(() => {
    if (!open) return;
    setName(profile?.name ?? "");
    setHost(profile?.host ?? "");
    setPort(String(profile?.port ?? DEFAULT_PORT));
    setUsername(profile?.username ?? "");
    setAuthKind(profile?.authKind ?? "password");
    setPrivateKey("");
    setPassword("");
    setPassphrase("");
    setShowPassword(false);
    setShowPassphrase(false);
    setCleared({ password: false, passphrase: false, privateKey: false });
    setErrors({});
    setBusy(false);
    // Reset only when a different profile opens; a parent refresh must not
    // overwrite the fields the user is editing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, profile?.id]);

  const editing = profile !== null;
  const hasPassword = (profile?.hasPassword ?? false) && !cleared.password;
  const hasPassphrase = (profile?.hasPassphrase ?? false) && !cleared.passphrase;
  const hasPrivateKey = (profile?.hasPrivateKey ?? false) && !cleared.privateKey;
  const passwordEntry = profile ? `servers:${profile.id}:password` : undefined;
  const passphraseEntry = profile ? `servers:${profile.id}:passphrase` : undefined;
  const privateKeyEntry = profile ? `servers:${profile.id}:privateKey` : undefined;

  const describeFailure = (error: unknown) => {
    if (isVaultLocked(error)) return t("vault.error.locked");
    const key = serverErrorCodeKey(error);
    return key ? t(key, { defaultValue: errorText(error) }) : errorText(error);
  };

  const validate = (): boolean => {
    const next: FieldErrors = {};
    if (!name.trim()) next.name = t("servers.form.validation.nameRequired");
    if (!host.trim()) next.host = t("servers.form.validation.hostRequired");
    if (!username.trim()) next.username = t("servers.form.validation.usernameRequired");

    const parsedPort = Number(port.trim());
    if (!port.trim() || !Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      next.port = t("servers.form.validation.portInvalid");
    }

    // Only a new profile needs a secret up front: an edit leaves the field
    // empty to keep what the vault already holds, and the engine rejects a
    // profile that would end up with no credential for its auth kind.
    if (authKind === "privateKey") {
      if (!privateKey.trim() && !editing) {
        next.privateKey = t("servers.form.validation.privateKeyRequired");
      }
    } else if (!password.trim() && !editing) {
      next.password = t("servers.form.validation.passwordRequired");
    }

    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const clearSecret = async (kind: SecretKind) => {
    if (!profile || busy) return;
    setBusy(true);
    try {
      await withVaultUnlock(() => serverSecretClear(profile.id, kind));
      setCleared((current) => ({ ...current, [kind]: true }));
      if (kind === "password") setPassword("");
      else setPassphrase("");
      toast.success(
        t("servers.form.secretCleared", { defaultValue: "The stored secret was removed." })
      );
      onCleared?.();
    } catch (error) {
      toast.error(describeFailure(error));
    } finally {
      setBusy(false);
    }
  };

  const browseKey = async () => {
    try {
      const picked = await pickFile({
        title: t("servers.form.privateKey"),
        multiple: false,
        directory: false,
      });
      if (typeof picked === "string") {
        const file = await apiReadTextFile(picked);
        setPrivateKey(file.text);
      }
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!validate()) return;

    setBusy(true);
    const input: ServerProfileInput = {
      name: name.trim(),
      host: host.trim(),
      port: Number(port.trim()),
      username: username.trim(),
      authKind,
      // An empty string clears the vault entry; null keeps it.
      privateKey:
        authKind === "privateKey"
          ? privateKey || (cleared.privateKey ? "" : null)
          : cleared.privateKey
            ? ""
            : null,
      password: password || null,
      passphrase: authKind === "privateKey" ? passphrase || null : null,
      terminalType: profile?.terminalType ?? null,
      note: profile?.note ?? null,
      color: profile?.color ?? null,
    };

    try {
      const saved = await withVaultUnlock(() =>
        profile ? serverProfileUpdate(profile.id, input) : serverProfileCreate(input)
      );
      setPassword("");
      setPassphrase("");
      setBusy(false);
      onSaved(saved);
      onOpenChange(false);
    } catch (error) {
      toast.error(describeFailure(error));
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-4 overflow-hidden sm:max-w-xl">
        <DialogHeader className="shrink-0">
          <DialogTitle>
            {editing
              ? t("servers.form.editTitle", { defaultValue: "Edit server" })
              : t("servers.form.createTitle", { defaultValue: "Add server" })}
          </DialogTitle>
          <DialogDescription>
            {t("servers.form.description", {
              defaultValue: "Credentials are stored in this machine's encrypted vault.",
            })}
          </DialogDescription>
        </DialogHeader>

        <form
          ref={formRef}
          className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden"
          onSubmit={(event) => void submit(event)}
        >
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="server-form-name">{t("servers.form.name")}</Label>
              <Input
                id="server-form-name"
                value={name}
                aria-invalid={errors.name ? true : undefined}
                aria-describedby={errors.name ? "server-form-name-error" : undefined}
                onChange={(event) => setName(event.target.value)}
                placeholder={t("servers.form.namePlaceholder", { defaultValue: "Production web" })}
                autoFocus
              />
              <FieldError id="server-form-name-error" message={errors.name} />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_7rem]">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="server-form-host">{t("servers.form.host")}</Label>
                <Input
                  id="server-form-host"
                  value={host}
                  aria-invalid={errors.host ? true : undefined}
                  aria-describedby={errors.host ? "server-form-host-error" : undefined}
                  onChange={(event) => setHost(event.target.value)}
                  placeholder="10.0.0.12"
                  spellCheck={false}
                />
                <FieldError id="server-form-host-error" message={errors.host} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="server-form-port">{t("servers.form.port")}</Label>
                <Input
                  id="server-form-port"
                  value={port}
                  inputMode="numeric"
                  aria-invalid={errors.port ? true : undefined}
                  aria-describedby={errors.port ? "server-form-port-error" : undefined}
                  onChange={(event) => setPort(event.target.value.replace(/[^0-9]/g, ""))}
                />
                <FieldError id="server-form-port-error" message={errors.port} />
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="server-form-username">{t("servers.form.username")}</Label>
              <Input
                id="server-form-username"
                value={username}
                aria-invalid={errors.username ? true : undefined}
                aria-describedby={errors.username ? "server-form-username-error" : undefined}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="root"
                spellCheck={false}
              />
              <FieldError id="server-form-username-error" message={errors.username} />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="server-form-auth">{t("servers.form.authKind")}</Label>
              <Select value={authKind} onValueChange={(value) => setAuthKind(value as AuthKind)}>
                <SelectTrigger id="server-form-auth" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="password">
                    {t("servers.form.authPassword", { defaultValue: "Password" })}
                  </SelectItem>
                  <SelectItem value="privateKey">
                    {t("servers.form.authKey", { defaultValue: "Private key" })}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            {authKind === "privateKey" ? (
              <>
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Label htmlFor="server-form-key">{t("servers.form.privateKey")}</Label>
                      {hasPrivateKey && <VaultEntryBadge entryId={privateKeyEntry} interactive />}
                    </div>
                    <div className="flex items-center gap-1">
                      {hasPrivateKey && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          aria-label={t("vault.badge.openHint")}
                          title={t("vault.badge.openHint")}
                          onClick={() => void openVaultWindow(privateKeyEntry)}
                        >
                          <Eye />
                        </Button>
                      )}
                      {hasPrivateKey && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          onClick={() =>
                            setCleared((current) => ({ ...current, privateKey: true }))
                          }
                        >
                          <Trash2 />
                          {t("servers.form.clearSecret", { defaultValue: "Clear" })}
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="secondary"
                        size="xs"
                        aria-label={t("servers.form.browse", { defaultValue: "Browse" })}
                        title={t("servers.form.browse", { defaultValue: "Browse" })}
                        onClick={() => void browseKey()}
                      >
                        <FolderOpen />
                        {t("servers.form.browse", { defaultValue: "Browse" })}
                      </Button>
                    </div>
                  </div>
                  <Textarea
                    id="server-form-key"
                    rows={6}
                    className="font-mono text-xs"
                    value={privateKey}
                    aria-invalid={errors.privateKey ? true : undefined}
                    aria-describedby={errors.privateKey ? "server-form-key-error" : undefined}
                    onChange={(event) => setPrivateKey(event.target.value)}
                    placeholder={
                      hasPrivateKey
                        ? "••••••"
                        : t("servers.form.privateKeyPlaceholder", {
                            defaultValue: "-----BEGIN OPENSSH PRIVATE KEY-----",
                          })
                    }
                    spellCheck={false}
                  />
                  <FieldError id="server-form-key-error" message={errors.privateKey} />
                  {cleared.privateKey && editing && !privateKey.trim() && (
                    <p className="text-muted-foreground text-xs">
                      {t("servers.form.privateKeyWillClear", {
                        defaultValue: "The saved private key is removed when you save.",
                      })}
                    </p>
                  )}
                  {editing && hasPrivateKey && (
                    <p className="text-muted-foreground text-xs">
                      {t("servers.form.secretKeepHint", {
                        defaultValue: "Leave blank to keep the saved private key.",
                      })}
                    </p>
                  )}
                </div>

                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Label htmlFor="server-form-passphrase">{t("servers.form.passphrase")}</Label>
                      {hasPassphrase && <VaultEntryBadge entryId={passphraseEntry} interactive />}
                    </div>
                    {hasPassphrase && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={busy}
                        onClick={() => void clearSecret("passphrase")}
                      >
                        <Trash2 />
                        {t("servers.form.clearSecret", { defaultValue: "Clear" })}
                      </Button>
                    )}
                  </div>
                  <div className="relative">
                    <Input
                      id="server-form-passphrase"
                      type={showPassphrase ? "text" : "password"}
                      value={passphrase}
                      autoComplete="new-password"
                      className="pr-10"
                      placeholder={hasPassphrase ? "••••••" : undefined}
                      onChange={(event) => setPassphrase(event.target.value)}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="absolute top-1/2 right-1.5 -translate-y-1/2"
                      aria-label={
                        hasPassphrase && !passphrase
                          ? t("vault.badge.openHint")
                          : showPassphrase
                            ? t("servers.form.hideSecret", { defaultValue: "Hide secret" })
                            : t("servers.form.showSecret", { defaultValue: "Show secret" })
                      }
                      title={hasPassphrase && !passphrase ? t("vault.badge.openHint") : undefined}
                      onClick={() => {
                        if (hasPassphrase && !passphrase) {
                          void openVaultWindow(passphraseEntry);
                          return;
                        }
                        setShowPassphrase((current) => !current);
                      }}
                    >
                      {showPassphrase ? <EyeOff /> : <Eye />}
                    </Button>
                  </div>
                  <p className="text-muted-foreground text-xs">
                    {t("servers.form.vaultHint", {
                      defaultValue:
                        "The secret is stored in the encrypted vault; leave blank to keep it.",
                    })}
                  </p>
                </div>
              </>
            ) : (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Label htmlFor="server-form-password">{t("servers.form.password")}</Label>
                    {hasPassword && <VaultEntryBadge entryId={passwordEntry} interactive />}
                  </div>
                  {hasPassword && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={busy}
                      onClick={() => void clearSecret("password")}
                    >
                      <Trash2 />
                      {t("servers.form.clearSecret", { defaultValue: "Clear" })}
                    </Button>
                  )}
                </div>
                <div className="relative">
                  <Input
                    id="server-form-password"
                    type={showPassword ? "text" : "password"}
                    value={password}
                    autoComplete="new-password"
                    className="pr-10"
                    aria-invalid={errors.password ? true : undefined}
                    aria-describedby={
                      errors.password
                        ? "server-form-password-error server-form-password-hint"
                        : "server-form-password-hint"
                    }
                    placeholder={hasPassword ? "••••••" : undefined}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="absolute top-1/2 right-1.5 -translate-y-1/2"
                    aria-label={
                      hasPassword && !password
                        ? t("vault.badge.openHint")
                        : showPassword
                          ? t("servers.form.hideSecret", { defaultValue: "Hide secret" })
                          : t("servers.form.showSecret", { defaultValue: "Show secret" })
                    }
                    title={hasPassword && !password ? t("vault.badge.openHint") : undefined}
                    onClick={() => {
                      if (hasPassword && !password) {
                        void openVaultWindow(passwordEntry);
                        return;
                      }
                      setShowPassword((current) => !current);
                    }}
                  >
                    {showPassword ? <EyeOff /> : <Eye />}
                  </Button>
                </div>
                <p id="server-form-password-hint" className="text-muted-foreground text-xs">
                  {t("servers.form.vaultHint", {
                    defaultValue:
                      "The secret is stored in the encrypted vault; leave blank to keep it.",
                  })}
                </p>
                <FieldError id="server-form-password-error" message={errors.password} />
              </div>
            )}
          </div>

          <DialogFooter className="shrink-0">
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              {t("servers.form.cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <KeyRound />}
              {t("servers.form.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
