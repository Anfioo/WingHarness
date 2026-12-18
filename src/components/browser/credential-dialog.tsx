import { useEffect, useRef, useState, type FormEvent } from "react";
import { AlertCircle, Eye, EyeOff, Loader2 } from "lucide-react";
import type { BrowserCredentialInput, BrowserCredentialView } from "@/commands";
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
import { useAppTranslation } from "@/hooks/use-app-translation";

export type CredentialDialogProps = {
  open: boolean;
  /** The site the account belongs to; it is not editable here. */
  origin: string;
  /** `null` creates a new account; otherwise the entry being edited. */
  entry: BrowserCredentialView | null;
  onOpenChange: (open: boolean) => void;
  /** Rejects on failure; the caller maps the copy into `error`. */
  onSave: (input: BrowserCredentialInput) => Promise<void>;
  /** The mapped i18n copy of a failed save, or `null`. */
  error: string | null;
};

/** The host a label starts from when the user has not set one. */
function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/**
 * Create / edit dialog for one website account.
 *
 * The origin is fixed by the tab the panel was opened on, so changing sites is
 * a delete and a re-add, not an edit. The password is held only while the
 * dialog is open: closing it clears the field, and an edit that leaves it empty
 * keeps the stored one.
 */
export function CredentialDialog({
  open,
  origin,
  entry,
  onOpenChange,
  onSave,
  error,
}: CredentialDialogProps) {
  const { t } = useAppTranslation();

  const [label, setLabel] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      // The password must not outlive the dialog.
      setPassword("");
      setVisible(false);
      return;
    }

    setLabel(entry?.label || hostOf(origin));
    setUsername(entry?.username ?? "");
    setPassword("");
    setVisible(false);
    setPasswordError(null);
    setSaving(false);
  }, [open, entry, origin]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;

    if (!entry && password === "") {
      setPasswordError(t("browser.credentials.passwordRequired"));
      passwordRef.current?.focus();
      return;
    }

    setPasswordError(null);
    setSaving(true);
    try {
      await onSave({
        id: entry?.id ?? null,
        origin,
        // The backend trims and defaults these; send what the user typed.
        username: username.trim(),
        label: label.trim(),
        password: password === "" ? null : password,
      });
      onOpenChange(false);
    } catch {
      // `error` carries the mapped copy; keep every field as the user left it.
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {entry ? t("browser.credentials.edit") : t("browser.credentials.add")}
          </DialogTitle>
          <DialogDescription className="font-mono text-xs">{origin}</DialogDescription>
        </DialogHeader>

        <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="browser-credential-label">{t("browser.credentials.label")}</Label>
            <Input
              id="browser-credential-label"
              value={label}
              placeholder={t("browser.credentials.labelPlaceholder")}
              onChange={(event) => setLabel(event.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="browser-credential-username">{t("browser.credentials.username")}</Label>
            <Input
              id="browser-credential-username"
              value={username}
              placeholder={t("browser.credentials.usernamePlaceholder")}
              autoComplete="username"
              autoFocus
              onChange={(event) => setUsername(event.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="browser-credential-password">{t("browser.credentials.password")}</Label>
            <div className="flex items-center gap-2">
              <Input
                ref={passwordRef}
                id="browser-credential-password"
                type={visible ? "text" : "password"}
                value={password}
                placeholder={entry ? t("browser.credentials.passwordKeep") : undefined}
                aria-invalid={passwordError ? true : undefined}
                aria-describedby={
                  passwordError
                    ? "browser-credential-password-error"
                    : entry
                      ? "browser-credential-password-hint"
                      : undefined
                }
                autoComplete={entry ? "off" : "new-password"}
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (passwordError) setPasswordError(null);
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t(
                  visible ? "browser.credentials.hidePassword" : "browser.credentials.showPassword"
                )}
                aria-pressed={visible}
                title={t(
                  visible ? "browser.credentials.hidePassword" : "browser.credentials.showPassword"
                )}
                onClick={() => setVisible((current) => !current)}
              >
                {visible ? (
                  <EyeOff className="size-3.5" aria-hidden />
                ) : (
                  <Eye className="size-3.5" aria-hidden />
                )}
              </Button>
            </div>
            {passwordError ? (
              <p
                id="browser-credential-password-error"
                role="alert"
                className="text-foreground flex items-start gap-1.5 text-xs"
              >
                <AlertCircle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                <span className="min-w-0 break-words">{passwordError}</span>
              </p>
            ) : (
              entry && (
                <p id="browser-credential-password-hint" className="text-muted-foreground text-xs">
                  {t("browser.credentials.passwordKeep")}
                </p>
              )
            )}
          </div>

          {error && (
            <p role="alert" className="text-foreground flex items-start gap-1.5 text-xs">
              <AlertCircle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 break-words">{error}</span>
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              {t("browser.credentials.cancel")}
            </Button>
            <Button type="submit" disabled={saving}>
              {saving && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
              {t("browser.credentials.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
