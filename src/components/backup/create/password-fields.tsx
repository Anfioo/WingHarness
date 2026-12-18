import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { BACKUP_MIN_PASSWORD_LENGTH } from "@/hooks/use-backup-create";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ErrorNote } from "../error-note";

type PasswordFieldsProps = {
  password: string;
  confirm: string;
  onPasswordChange: (value: string) => void;
  onConfirmChange: (value: string) => void;
  disabled?: boolean;
};

/** The archive password and its confirmation, with the two live checks. */
export function PasswordFields({
  password,
  confirm,
  onPasswordChange,
  onConfirmChange,
  disabled = false,
}: PasswordFieldsProps) {
  const { t } = useAppTranslation();
  const [visible, setVisible] = useState(false);

  const tooShort = password.length > 0 && password.length < BACKUP_MIN_PASSWORD_LENGTH;
  const mismatch = confirm.length > 0 && confirm !== password;
  const type = visible ? "text" : "password";

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="backup-password">{t("backup.password.label")}</Label>
        <Input
          id="backup-password"
          type={type}
          autoComplete="new-password"
          value={password}
          disabled={disabled}
          aria-invalid={tooShort || undefined}
          aria-describedby={tooShort ? "backup-password-error" : undefined}
          onChange={(event) => onPasswordChange(event.target.value)}
        />
        {tooShort && (
          <ErrorNote id="backup-password-error">{t("backup.password.tooShort")}</ErrorNote>
        )}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="backup-password-confirm">{t("backup.password.confirm")}</Label>
        <div className="flex gap-2">
          <Input
            id="backup-password-confirm"
            type={type}
            autoComplete="new-password"
            value={confirm}
            disabled={disabled}
            aria-invalid={mismatch || undefined}
            aria-describedby={mismatch ? "backup-password-confirm-error" : undefined}
            onChange={(event) => onConfirmChange(event.target.value)}
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            disabled={disabled}
            aria-label={visible ? t("backup.password.hide") : t("backup.password.show")}
            title={visible ? t("backup.password.hide") : t("backup.password.show")}
            onClick={() => setVisible((current) => !current)}
          >
            {visible ? <EyeOff /> : <Eye />}
          </Button>
        </div>
        {mismatch && (
          <ErrorNote id="backup-password-confirm-error">{t("backup.password.mismatch")}</ErrorNote>
        )}
      </div>
    </div>
  );
}
