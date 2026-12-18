import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAppTranslation } from "@/hooks/use-app-translation";

type RestorePasswordFormProps = {
  password: string;
  onChange: (value: string) => void;
  /** Derives the key and runs the dry run. */
  onSubmit: () => void;
  /** True while preflight is deriving the key. */
  busy: boolean;
  /** Marks the field when the last attempt was rejected as a wrong password. */
  invalid?: boolean;
  describedBy?: string;
};

/**
 * The first restore-mode step: the archive password. Submitting runs the whole
 * preflight (KDF plus dry run), which is why the button says it is deriving a
 * key for a second before the list appears.
 */
export function RestorePasswordForm({
  password,
  onChange,
  onSubmit,
  busy,
  invalid = false,
  describedBy,
}: RestorePasswordFormProps) {
  const { t } = useAppTranslation();
  const [visible, setVisible] = useState(false);

  return (
    <form
      className="max-w-md space-y-4 rounded-lg border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <div className="space-y-2">
        <Label htmlFor="backup-restore-password">{t("backup.password.label")}</Label>
        <div className="flex gap-2">
          <Input
            id="backup-restore-password"
            autoFocus
            autoComplete="current-password"
            type={visible ? "text" : "password"}
            value={password}
            disabled={busy}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            onChange={(event) => onChange(event.target.value)}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9 shrink-0"
            onClick={() => setVisible((current) => !current)}
          >
            {visible ? t("backup.password.hide") : t("backup.password.show")}
          </Button>
        </div>
      </div>
      <Button type="submit" disabled={busy || password.length === 0}>
        {busy && <Loader2 className="animate-spin" />}
        {busy ? t("backup.password.deriving") : t("backup.verify.decrypt")}
      </Button>
    </form>
  );
}
