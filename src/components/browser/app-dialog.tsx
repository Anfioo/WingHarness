import { useEffect, useState, type FormEvent } from "react";
import { FileSearch, FolderOpen, Loader2 } from "lucide-react";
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

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return <p className="text-destructive text-xs">{message}</p>;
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
    if (!label.trim()) next.label = t("browser.error.invalidInput");
    if (!path.trim() || !isExecutablePath(path.trim())) {
      next.path = t("browser.error.invalidInput");
    }

    setErrors(next);
    return Object.keys(next).length === 0;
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
              id="browser-app-label"
              value={label}
              aria-invalid={errors.label ? true : undefined}
              onChange={(event) => setLabel(event.target.value)}
              autoFocus
            />
            <FieldError message={errors.label} />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="browser-app-path">{t("browser.apps.path")}</Label>
            <div className="flex items-center gap-2">
              <Input
                id="browser-app-path"
                value={path}
                readOnly
                aria-invalid={errors.path ? true : undefined}
              />
              <Button type="button" variant="outline" size="sm" onClick={() => void chooseFile()}>
                <FileSearch className="size-3.5" />
                {t("browser.apps.choose")}
              </Button>
            </div>
            <FieldError message={errors.path} />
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
            <div className="flex items-center gap-2">
              <Input
                id="browser-app-workdir"
                value={workdir}
                onChange={(event) => setWorkdir(event.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void chooseWorkdir()}
              >
                <FolderOpen className="size-3.5" />
                {t("browser.apps.choose")}
              </Button>
            </div>
          </div>

          {error && <p className="text-destructive text-xs">{error}</p>}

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
              {saving && <Loader2 className="size-3.5 animate-spin" />}
              {t("browser.bookmark.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
