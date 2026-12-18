import { useEffect, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, Eye, EyeOff, Loader2, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { frpProfileCreate, frpProfileUpdate } from "@/commands/services/frp";
import {
  frpErrorCode,
  isFrpError,
  type FrpProfile,
  type FrpProfileInput,
  type RuntimePolicy,
  type RuntimeView,
} from "@/commands/services/frp/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { VaultEntryBadge } from "@/components/vault/vault-entry-badge";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { withVaultUnlock } from "@/hooks/use-vault-unlock";
import { formatVersion, frpFailureKey } from "@/lib/frp/format";
import { cn } from "@/lib/utils";
import { openVaultWindow } from "@/lib/vault-window";

const DEFAULT_PORT = 7000;
const NAME_MAX_LENGTH = 80;

type FieldName = "name" | "serverAddr" | "serverPort" | "token" | "runtime";

type FieldErrors = Partial<Record<FieldName, string>>;

const FIELD_VALIDATION_KEYS: Record<FieldName, string> = {
  name: "frp.serverForm.validation.name",
  serverAddr: "frp.serverForm.validation.serverAddr",
  serverPort: "frp.serverForm.validation.serverPort",
  token: "frp.error.invalidInput",
  runtime: "frp.serverForm.validation.runtime",
};

/** Maps the engine's `detail.field` onto this form's own fields. */
function backendField(error: unknown): FieldName | null {
  if (!isFrpError(error) || !error.detail) return null;
  const field = error.detail.field;
  if (typeof field !== "string") return null;
  switch (field) {
    case "name":
      return "name";
    case "serverAddr":
    case "server_addr":
      return "serverAddr";
    case "serverPort":
    case "server_port":
      return "serverPort";
    case "token":
      return "token";
    case "runtimeId":
    case "runtime_id":
    case "runtimePolicy":
    case "runtime_policy":
      return "runtime";
    default:
      return null;
  }
}

export type ServerFormDialogProps = {
  open: boolean;
  /** `null` creates a new profile; a profile edits that one in place. */
  profile: FrpProfile | null;
  runtimes: RuntimeView[];
  onOpenChange: (open: boolean) => void;
  onSaved: (profile: FrpProfile) => void;
};

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-foreground flex items-start gap-1.5 text-xs">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">{message}</span>
    </p>
  );
}

/**
 * Create / edit dialog for a server profile.
 *
 * The auth token lives in the credential vault, so this form only knows whether
 * one exists (`hasToken`). Editing starts with an empty token field: leaving it
 * empty keeps the stored token, a typed value replaces it, and the clear button
 * sends an empty string to remove it. Validation mirrors the engine's rules;
 * when the engine still rejects an input, its `detail.field` decides which field
 * shows the message.
 */
export function ServerFormDialog({
  open,
  profile,
  runtimes,
  onOpenChange,
  onSaved,
}: ServerFormDialogProps) {
  const { t } = useAppTranslation();

  const [name, setName] = useState("");
  const [serverAddr, setServerAddr] = useState("");
  const [serverPort, setServerPort] = useState(String(DEFAULT_PORT));
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [clearedToken, setClearedToken] = useState(false);
  const [runtimePolicy, setRuntimePolicy] = useState<RuntimePolicy>("recommended");
  const [runtimeId, setRuntimeId] = useState<string | null>(null);
  const [reconnectEnabled, setReconnectEnabled] = useState(true);
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!open || Object.keys(errors).length === 0) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors, open]);

  // Reset only when the dialog opens: a workspace refresh while the dialog
  // stands must not wipe what the user is typing.
  useEffect(() => {
    if (!open) return;
    setName(profile?.name ?? "");
    setServerAddr(profile?.serverAddr ?? "");
    setServerPort(String(profile?.serverPort ?? DEFAULT_PORT));
    setToken("");
    setShowToken(false);
    setClearedToken(false);
    setRuntimePolicy(profile?.runtimePolicy ?? "recommended");
    setRuntimeId(profile?.runtimeId ?? null);
    setReconnectEnabled(profile?.reconnectEnabled ?? true);
    setNote(profile?.note ?? "");
    setErrors({});
    setBusy(false);
    // Reset only when a different profile opens; a workspace refresh must not
    // overwrite the fields the user is editing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, profile?.id]);

  const describeFailure = (error: unknown): string => {
    const key = frpFailureKey(error);
    const message = isFrpError(error) ? error.message.trim() : "";
    if (!key) return message || String(error);
    return message ? `${t(key)}: ${message}` : t(key);
  };

  const validate = (): boolean => {
    const next: FieldErrors = {};
    const trimmedName = name.trim();
    if (!trimmedName || [...trimmedName].length > NAME_MAX_LENGTH) {
      next.name = t(FIELD_VALIDATION_KEYS.name);
    }

    const trimmedAddr = serverAddr.trim();
    if (!trimmedAddr || /^https?:\/\//i.test(trimmedAddr)) {
      next.serverAddr = t(FIELD_VALIDATION_KEYS.serverAddr);
    }

    const parsedPort = Number(serverPort.trim());
    if (
      !serverPort.trim() ||
      !Number.isInteger(parsedPort) ||
      parsedPort < 1 ||
      parsedPort > 65535
    ) {
      next.serverPort = t(FIELD_VALIDATION_KEYS.serverPort);
    }

    if (runtimePolicy === "pinned" && !runtimeId) {
      next.runtime = t(FIELD_VALIDATION_KEYS.runtime);
    }

    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!validate()) return;

    const input: FrpProfileInput = {
      name: name.trim(),
      serverAddr: serverAddr.trim(),
      serverPort: Number(serverPort.trim()),
      // null keeps the stored token, "" clears it, a value replaces it.
      token: token.trim() ? token : clearedToken ? "" : null,
      runtimePolicy,
      runtimeId: runtimePolicy === "pinned" ? runtimeId : null,
      reconnectEnabled,
      note: note.trim(),
    };

    setBusy(true);
    try {
      const saved = await withVaultUnlock(() =>
        profile ? frpProfileUpdate(profile.id, input) : frpProfileCreate(input)
      );
      setBusy(false);
      onSaved(saved);
      onOpenChange(false);
    } catch (error) {
      const field = backendField(error);
      if (field) {
        const conflict = frpErrorCode(error) === "conflict";
        setErrors((current) => ({
          ...current,
          [field]:
            conflict && field === "name"
              ? t("frp.serverForm.validation.nameTaken")
              : t(FIELD_VALIDATION_KEYS[field]),
        }));
      } else {
        toast.error(describeFailure(error));
      }
      setBusy(false);
    }
  };

  const editing = profile !== null;
  const hasToken = (profile?.hasToken ?? false) && !clearedToken;
  const tokenEntry = profile ? `frp:${profile.id}:token` : undefined;

  const changeRuntimePolicy = (value: RuntimePolicy) => {
    setRuntimePolicy(value);
    if (value === "pinned" && !runtimeId) setRuntimeId(runtimes[0]?.id ?? null);
    if (value === "recommended") setRuntimeId(null);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-4 overflow-hidden sm:max-w-xl">
        <DialogHeader className="shrink-0">
          <DialogTitle>
            {editing ? t("frp.serverForm.titleEdit") : t("frp.serverForm.titleCreate")}
          </DialogTitle>
        </DialogHeader>

        <form
          ref={formRef}
          className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden"
          onSubmit={(event) => void submit(event)}
        >
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="frp-profile-name">{t("frp.serverForm.name")}</Label>
              <Input
                id="frp-profile-name"
                value={name}
                aria-invalid={errors.name ? true : undefined}
                aria-describedby={errors.name ? "frp-profile-name-error" : undefined}
                onChange={(event) => setName(event.target.value)}
                autoFocus
              />
              <FieldError id="frp-profile-name-error" message={errors.name} />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_7rem]">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="frp-profile-addr">{t("frp.serverForm.serverAddr")}</Label>
                <Input
                  id="frp-profile-addr"
                  value={serverAddr}
                  aria-invalid={errors.serverAddr ? true : undefined}
                  aria-describedby={errors.serverAddr ? "frp-profile-addr-error" : undefined}
                  onChange={(event) => setServerAddr(event.target.value)}
                  placeholder="frps.example.com"
                  spellCheck={false}
                />
                <FieldError id="frp-profile-addr-error" message={errors.serverAddr} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="frp-profile-port">{t("frp.serverForm.serverPort")}</Label>
                <Input
                  id="frp-profile-port"
                  value={serverPort}
                  inputMode="numeric"
                  aria-invalid={errors.serverPort ? true : undefined}
                  aria-describedby={errors.serverPort ? "frp-profile-port-error" : undefined}
                  onChange={(event) => setServerPort(event.target.value.replace(/[^0-9]/g, ""))}
                />
                <FieldError id="frp-profile-port-error" message={errors.serverPort} />
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Label htmlFor="frp-profile-token">{t("frp.serverForm.token")}</Label>
                  {hasToken && <VaultEntryBadge entryId={tokenEntry} interactive />}
                </div>
                {hasToken && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={busy}
                    onClick={() => {
                      setClearedToken(true);
                      setToken("");
                      setShowToken(false);
                    }}
                  >
                    <Trash2 />
                    {t("frp.serverForm.clearToken", { defaultValue: "Clear token" })}
                  </Button>
                )}
              </div>
              <div className="relative">
                <Input
                  id="frp-profile-token"
                  type={showToken ? "text" : "password"}
                  value={token}
                  autoComplete="new-password"
                  className="pr-10"
                  aria-invalid={errors.token ? true : undefined}
                  aria-describedby={errors.token ? "frp-profile-token-error" : undefined}
                  placeholder={hasToken ? "••••••" : undefined}
                  onChange={(event) => setToken(event.target.value)}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="absolute top-1/2 right-1.5 -translate-y-1/2"
                  aria-label={
                    hasToken && !token.trim()
                      ? t("vault.badge.openHint")
                      : showToken
                        ? t("frp.serverForm.hideToken")
                        : t("frp.serverForm.showToken")
                  }
                  title={
                    hasToken && !token.trim()
                      ? t("vault.badge.openHint")
                      : showToken
                        ? t("frp.serverForm.hideToken")
                        : t("frp.serverForm.showToken")
                  }
                  onClick={() => {
                    if (hasToken && !token.trim()) {
                      void openVaultWindow(tokenEntry);
                      return;
                    }
                    setShowToken((current) => !current);
                  }}
                >
                  {showToken ? <EyeOff /> : <Eye />}
                </Button>
              </div>
              {clearedToken && !token.trim() ? (
                <p className="text-muted-foreground text-xs">
                  {t("frp.serverForm.tokenWillClear", {
                    defaultValue: "The saved token is removed when you save.",
                  })}
                </p>
              ) : hasToken ? (
                <p className="text-muted-foreground text-xs">
                  {t("frp.serverForm.secretKeepHint", {
                    defaultValue: "Leave blank to keep the stored token.",
                  })}
                </p>
              ) : null}
              <FieldError id="frp-profile-token-error" message={errors.token} />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="frp-profile-runtime-policy">
                {t("frp.serverForm.runtimePolicy")}
              </Label>
              <Select
                value={runtimePolicy}
                onValueChange={(value) => changeRuntimePolicy(value as RuntimePolicy)}
              >
                <SelectTrigger id="frp-profile-runtime-policy" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="recommended">
                    {t("frp.serverForm.runtimeRecommended")}
                  </SelectItem>
                  <SelectItem value="pinned">{t("frp.serverForm.runtimePinned")}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {runtimePolicy === "pinned" && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="frp-profile-runtime">{t("frp.serverForm.runtime")}</Label>
                {runtimes.length === 0 ? (
                  <p className="text-muted-foreground text-xs">
                    {t("frp.serverForm.runtimeEmpty")}
                  </p>
                ) : (
                  <Select value={runtimeId ?? ""} onValueChange={(value) => setRuntimeId(value)}>
                    <SelectTrigger
                      id="frp-profile-runtime"
                      aria-invalid={errors.runtime ? true : undefined}
                      aria-describedby={errors.runtime ? "frp-profile-runtime-error" : undefined}
                      className={cn("w-full", errors.runtime && "border-destructive")}
                    >
                      <SelectValue placeholder={t("frp.serverForm.runtimePlaceholder")} />
                    </SelectTrigger>
                    <SelectContent>
                      {runtimes.map((runtime) => (
                        <SelectItem key={runtime.id} value={runtime.id}>
                          {formatVersion(runtime.version)} · {runtime.platform}/
                          {runtime.architecture}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                <FieldError id="frp-profile-runtime-error" message={errors.runtime} />
              </div>
            )}

            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="frp-profile-reconnect">{t("frp.serverForm.reconnect")}</Label>
              <Switch
                id="frp-profile-reconnect"
                checked={reconnectEnabled}
                onCheckedChange={setReconnectEnabled}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="frp-profile-note">{t("frp.serverForm.note")}</Label>
              <Textarea
                id="frp-profile-note"
                rows={3}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </div>
          </div>

          <DialogFooter className="shrink-0">
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              {t("frp.common.cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <Save />}
              {t("frp.common.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
