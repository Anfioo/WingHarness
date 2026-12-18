import { useEffect, useRef, useState, type FormEvent } from "react";
import { AlertCircle, FileSearch, FolderOpen, Loader2 } from "lucide-react";
import { open as pickPath } from "@tauri-apps/plugin-dialog";
import { browser as browserCommands, type LocalApp } from "@/commands";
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
import { useAppTranslation } from "@/hooks/use-app-translation";

export type AppDialogProps = {
  open: boolean;
  /** `null` creates a new app; otherwise the entry being edited. */
  app: LocalApp | null;
  onOpenChange: (open: boolean) => void;
  /** Only closes on success — the caller decides, not this form. */
  onSave: (app: LocalApp) => Promise<void>;
};

type FieldErrors = {
  label?: string;
  path?: string;
};

const EXECUTABLE_EXTENSIONS = ["exe", "lnk"];

/** The file name without its extension, used as the default label. */
function fileStem(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/** Whether a path names an `.exe` or `.lnk`, case-insensitively. */
function isExecutablePath(path: string): boolean {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return false;
  return EXECUTABLE_EXTENSIONS.includes(path.slice(dot + 1).toLowerCase());
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-foreground flex items-start gap-1.5 text-xs">
      <AlertCircle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{message}</span>
    </p>
  );
}

/**
 * Create / edit dialog for one local app.
 *
 * The form owns only its fields and their validation. Saving is injected by the
 * caller (`useBrowserApps().save`), so the dialog never touches a command and a
 * failure stays here, with the mapped copy, instead of closing the dialog.
 */
export function AppDialog({ open, app, onOpenChange, onSave }: AppDialogProps) {
  const { t } = useAppTranslation();

  const [label, setLabel] = useState("");
  const [path, setPath] = useState("");
  const [args, setArgs] = useState("");
  const [workdir, setWorkdir] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const labelRef = useRef<HTMLInputElement>(null);
  const chooseFileRef = useRef<HTMLButtonElement>(null);

  // Refill only when the dialog opens or switches to another entry: a list
  // refresh while it stands must not wipe what the user is typing.
  useEffect(() => {
    if (!open) {
      setError(null);
      setErrors({});
      return;
    }

    setLabel(app?.label ?? "");
    setPath(app?.path ?? "");
    setArgs(app?.args ?? "");
    setWorkdir(app?.workdir ?? "");
    setErrors({});
    setError(null);
    setSaving(false);
  }, [open, app]);

  const chooseFile = async () => {
    try {
      const picked = await pickPath({
        multiple: false,
        directory: false,
        filters: [{ name: "Executable", extensions: EXECUTABLE_EXTENSIONS }],
      });
      if (typeof picked !== "string") return;

      setPath(picked);
      setErrors((current) => ({ ...current, path: undefined }));
      // The file name is a good first guess for a name the user never set.
      setLabel((current) => (current.trim() ? current : fileStem(picked)));
    } catch (failure) {
      console.error("Failed to open the file picker:", failure);
    }
  };

  const chooseWorkdir = async () => {
    try {
      const picked = await pickPath({ multiple: false, directory: true });
      if (typeof picked !== "string") return;
      setWorkdir(picked);
    } catch (failure) {
      console.error("Failed to open the directory picker:", failure);
    }
  };

  const validate = (): boolean => {
    const next: FieldErrors = {};
    if (!label.trim()) next.label = t("browser.apps.labelRequired");
    if (!path.trim() || !isExecutablePath(path.trim())) {
      next.path = t("browser.apps.pathInvalid");
    }

    setErrors(next);
    if (next.label) {
      labelRef.current?.focus();
      return false;
    }
    if (next.path) {
      // The path field is read-only; focus the picker that can fix it.
      chooseFileRef.current?.focus();
      return false;
    }
    return true;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!validate()) return;

    setSaving(true);
    setError(null);
    try {
      await onSave({
        id: app?.id ?? "",
        label: label.trim(),
        path: path.trim(),
        // Plain text: the backend splits it into one argument array. Do not
        // split or validate quoting here.
        args: args.trim() ? args : null,
        workdir: workdir.trim() ? workdir.trim() : null,
        icon: app?.icon ?? null,
      });
      onOpenChange(false);
    } catch (failure) {
      const code = browserCommands.isBrowserError(failure) ? failure.code : "internal";
      setError(t(browserCommands.browserErrorKey(code)));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{app ? t("browser.apps.edit") : t("browser.apps.add")}</DialogTitle>
        </DialogHeader>

        <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="browser-app-label">{t("browser.apps.label")}</Label>
            <Input
              ref={labelRef}
              id="browser-app-label"
              value={label}
              aria-invalid={errors.label ? true : undefined}
              aria-describedby={errors.label ? "browser-app-label-error" : undefined}
              onChange={(event) => {
                setLabel(event.target.value);
                if (errors.label) setErrors((current) => ({ ...current, label: undefined }));
              }}
              autoFocus
            />
            <FieldError id="browser-app-label-error" message={errors.label} />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="browser-app-path">{t("browser.apps.path")}</Label>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
              <Input
                id="browser-app-path"
                value={path}
                readOnly
                aria-invalid={errors.path ? true : undefined}
                aria-describedby={errors.path ? "browser-app-path-error" : undefined}
              />
              <Button
                ref={chooseFileRef}
                type="button"
                variant="outline"
                size="sm"
                className="w-36 shrink-0 justify-center"
                aria-describedby={errors.path ? "browser-app-path-error" : undefined}
                onClick={() => void chooseFile()}
              >
                <FileSearch className="size-3.5" aria-hidden />
                {t("browser.apps.choose")}
              </Button>
            </div>
            <FieldError id="browser-app-path-error" message={errors.path} />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="browser-app-args">{t("browser.apps.args")}</Label>
            <Input
              id="browser-app-args"
              value={args}
              onChange={(event) => setArgs(event.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="browser-app-workdir">{t("browser.apps.workdir")}</Label>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
              <Input
                id="browser-app-workdir"
                value={workdir}
                onChange={(event) => setWorkdir(event.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-36 shrink-0 justify-center"
                onClick={() => void chooseWorkdir()}
              >
                <FolderOpen className="size-3.5" aria-hidden />
                {t("browser.apps.chooseFolder")}
              </Button>
            </div>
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
              {t("browser.bookmark.cancel")}
            </Button>
            <Button type="submit" disabled={saving}>
              {saving && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
              {t("browser.bookmark.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
