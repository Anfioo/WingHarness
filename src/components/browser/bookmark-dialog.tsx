import { useEffect, useRef, useState, type FormEvent } from "react";
import { AlertCircle, Loader2 } from "lucide-react";
import { browser as browserCommands, type Link } from "@/commands";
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

export type BookmarkDialogProps = {
  open: boolean;
  /** `null` creates a new bookmark; otherwise the entry being edited. */
  link: Link | null;
  onOpenChange: (open: boolean) => void;
  onSave: (link: Link) => Promise<void>;
};

/** The address bar's rule: no `scheme://` means `https://`. */
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * Create / edit dialog for one bookmark.
 *
 * Like `AppDialog`, saving is injected by the caller (`useBrowserLinks().save`).
 * The address gets the same `https://` completion as the address bar and no
 * deeper check: the real gate is the backend's navigation filter.
 */
export function BookmarkDialog({ open, link, onOpenChange, onSave }: BookmarkDialogProps) {
  const { t } = useAppTranslation();

  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const urlRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setError(null);
      setUrlError(null);
      return;
    }

    setUrl(link?.url ?? "");
    setLabel(link?.label ?? "");
    setUrlError(null);
    setError(null);
    setSaving(false);
  }, [open, link]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;

    const raw = url.trim();
    if (!raw) {
      setUrlError(t("browser.bookmark.urlRequired"));
      urlRef.current?.focus();
      return;
    }

    setUrlError(null);
    setError(null);
    setSaving(true);
    try {
      await onSave({
        id: link?.id ?? "",
        url: HAS_SCHEME.test(raw) ? raw : `https://${raw}`,
        // An empty label falls back to the host in the backend.
        label: label.trim(),
        createdAt: link?.createdAt ?? 0,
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
          <DialogTitle>{t("browser.bookmark.title")}</DialogTitle>
        </DialogHeader>

        <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="browser-bookmark-url">{t("browser.bookmark.url")}</Label>
            <Input
              ref={urlRef}
              id="browser-bookmark-url"
              value={url}
              aria-invalid={urlError ? true : undefined}
              aria-describedby={urlError ? "browser-bookmark-url-error" : undefined}
              onChange={(event) => {
                setUrl(event.target.value);
                if (urlError) setUrlError(null);
              }}
              autoFocus
            />
            {urlError && (
              <p
                id="browser-bookmark-url-error"
                role="alert"
                className="text-foreground flex items-start gap-1.5 text-xs"
              >
                <AlertCircle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                <span className="min-w-0 break-words">{urlError}</span>
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="browser-bookmark-label">{t("browser.bookmark.label")}</Label>
            <Input
              id="browser-bookmark-label"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
            />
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
