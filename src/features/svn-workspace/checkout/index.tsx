import { useCallback, useMemo, useRef, useState } from "react";
import { open as openDirectory } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowRight,
  Download,
  FolderOpen,
  Link as LinkIcon,
  RotateCcw,
} from "lucide-react";
import { toast } from "sonner";
import { svnCheckout, svnWorkspaceRemember } from "@/commands";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { openSvnWorkspaceWindow } from "@/lib/svn-windows";
import { cn } from "@/lib/utils";
import { confirmCheckout, probeCheckoutTarget, validateCheckoutDraft } from "./validation";

/** Last path segment of a URL or directory, used for the destination preview. */
function baseName(value: string) {
  const parts = value
    .replace(/\\/g, "/")
    .replace(/[\\/]+$/, "")
    .split("/");
  return parts[parts.length - 1] || value;
}

function FieldError({ id, message }: { id: string; message: string | null }) {
  if (!message) return null;
  return (
    <p id={id} className="text-foreground flex items-start gap-1 text-[11px] leading-snug">
      <AlertTriangle className="mt-0.5 size-3 shrink-0 text-red-600 dark:text-red-400" />
      <span className="min-w-0 [overflow-wrap:anywhere] break-words">{message}</span>
    </p>
  );
}

/**
 * The checkout panel: pull a repository down into a new working copy. Mirrors the
 * reference `CheckoutView.vue` — URL + target directory + optional pinned
 * revision — with the target picked through the dialog plugin's directory picker.
 *
 * On success the freshly checked-out copy is opened in its own window, the same
 * path the picker page uses: remember it, then open its window. A checkout into
 * an existing directory is confirmed first (SVN will write into whatever is
 * there); a failed existence probe aborts instead of being treated as "absent".
 */
export function CheckoutPanel() {
  const { t } = useAppTranslation();
  const [url, setUrl] = useState("");
  const [target, setTarget] = useState("");
  const [revision, setRevision] = useState("");
  const [busy, setBusy] = useState(false);
  const [preflight, setPreflight] = useState(false);
  const [output, setOutput] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [targetError, setTargetError] = useState<string | null>(null);
  const [revisionError, setRevisionError] = useState<string | null>(null);

  const urlRef = useRef<HTMLInputElement>(null);
  const targetRef = useRef<HTMLInputElement>(null);
  const revisionRef = useRef<HTMLInputElement>(null);
  const flowRef = useRef(false);

  const locked = busy || preflight;

  const destinationName = useMemo(() => {
    const trimmed = target.trim();
    if (!trimmed) {
      const fromUrl = url.trim() ? baseName(url.trim()) : "";
      return fromUrl || null;
    }
    // A target ending in a separator means "check out into this folder"; the
    // repository's own name becomes the destination.
    if (/[\\/]$/.test(trimmed)) {
      const fromUrl = url.trim() ? baseName(url.trim()) : "";
      return fromUrl || baseName(trimmed);
    }
    return baseName(trimmed);
  }, [target, url]);

  const browse = useCallback(async () => {
    const selected = await openDirectory({
      directory: true,
      multiple: false,
      title: t("svnWorkspace.checkout.target.dialogTitle"),
    });
    if (typeof selected === "string") {
      setTarget(selected);
      if (targetError) setTargetError(null);
    }
  }, [t, targetError]);

  const reset = useCallback(() => {
    setUrl("");
    setTarget("");
    setRevision("");
    setOutput("");
    setUrlError(null);
    setTargetError(null);
    setRevisionError(null);
  }, []);

  const doCheckout = useCallback(async () => {
    if (busy || flowRef.current) return;
    flowRef.current = true;
    setPreflight(true);
    try {
      const validation = validateCheckoutDraft(url, target, revision);
      setUrlError(validation.errors.url);
      setTargetError(validation.errors.target);
      setRevisionError(validation.errors.revision);
      if (!validation.valid) {
        if (validation.errors.url) urlRef.current?.focus();
        else if (validation.errors.target) targetRef.current?.focus();
        else if (validation.errors.revision) revisionRef.current?.focus();
        return;
      }

      // Warn when the target already exists: SVN writes into whatever is there.
      // A probe failure is not evidence that the directory is absent.
      let exists: boolean;
      try {
        exists = await probeCheckoutTarget(validation.values.target);
      } catch (error) {
        console.error("Failed to probe the checkout target:", error);
        setTargetError(t("svnWorkspace.checkout.target.probeFailed"));
        targetRef.current?.focus();
        return;
      }

      const ok = await confirmCheckout({
        target: validation.values.target,
        revision: validation.values.revision,
        exists,
      });
      if (!ok) return;

      setBusy(true);
      setOutput("");
      try {
        const result = await svnCheckout(
          validation.values.url,
          validation.values.target,
          validation.values.revision
        );
        setOutput(result.output);
        void svnWorkspaceRemember(validation.values.target).catch(() => undefined);
        await openSvnWorkspaceWindow(validation.values.target);
        toast.success(t("svnWorkspace.checkout.toast.success", { name: destinationName ?? "" }));
      } catch (err) {
        setOutput(`${t("svnWorkspace.common.error")}: ${String(err)}`);
        toast.error(t("svnWorkspace.checkout.toast.failed", { error: String(err) }));
      } finally {
        setBusy(false);
      }
    } finally {
      flowRef.current = false;
      setPreflight(false);
    }
  }, [busy, destinationName, revision, t, target, url]);

  const revisionHintId = "svn-checkout-revision-hint";
  const revisionDescribedBy = revisionError
    ? `${revisionHintId} svn-checkout-revision-error`
    : revisionHintId;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-auto">
      <div className="border-border border-b px-3 py-2">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          <Download className="text-muted-foreground size-4" />
          {t("svnWorkspace.checkout.title")}
        </span>
      </div>

      <div className="flex w-full flex-col gap-4 p-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="svn-checkout-url" className="text-xs">
            <LinkIcon className="mr-1 inline size-3.5" />
            {t("svnWorkspace.checkout.url.label")}
          </Label>
          <Input
            ref={urlRef}
            id="svn-checkout-url"
            value={url}
            disabled={locked}
            onChange={(event) => {
              setUrl(event.target.value);
              if (urlError) setUrlError(null);
            }}
            placeholder={t("svnWorkspace.checkout.url.placeholder")}
            aria-invalid={urlError ? true : undefined}
            aria-describedby={urlError ? "svn-checkout-url-error" : undefined}
            spellCheck={false}
            className="font-mono text-xs"
          />
          <FieldError id="svn-checkout-url-error" message={urlError} />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="svn-checkout-target" className="text-xs">
            <FolderOpen className="mr-1 inline size-3.5" />
            {t("svnWorkspace.checkout.target.label")}
          </Label>
          <div className="flex items-center gap-2">
            <Input
              ref={targetRef}
              id="svn-checkout-target"
              value={target}
              disabled={locked}
              onChange={(event) => {
                setTarget(event.target.value);
                if (targetError) setTargetError(null);
              }}
              placeholder={t("svnWorkspace.checkout.target.placeholder")}
              aria-invalid={targetError ? true : undefined}
              aria-describedby={targetError ? "svn-checkout-target-error" : undefined}
              spellCheck={false}
              className="font-mono text-xs"
            />
            <Button
              variant="outline"
              size="sm"
              className="h-9 shrink-0"
              disabled={locked}
              onClick={() => void browse()}
            >
              <FolderOpen className="size-3.5" />
              {t("svnWorkspace.checkout.target.browse")}
            </Button>
          </div>
          <FieldError id="svn-checkout-target-error" message={targetError} />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="svn-checkout-revision" className="text-xs">
            {t("svnWorkspace.checkout.revision.label")}
          </Label>
          <Input
            ref={revisionRef}
            id="svn-checkout-revision"
            value={revision}
            disabled={locked}
            onChange={(event) => {
              setRevision(event.target.value);
              if (revisionError) setRevisionError(null);
            }}
            placeholder={t("svnWorkspace.checkout.revision.placeholder")}
            aria-invalid={revisionError ? true : undefined}
            aria-describedby={revisionDescribedBy}
            inputMode="numeric"
            className="w-40 text-xs"
          />
          <span id={revisionHintId} className="text-muted-foreground text-[11px]">
            {t("svnWorkspace.checkout.revision.hint")}
          </span>
          <FieldError id="svn-checkout-revision-error" message={revisionError} />
        </div>

        <div className="border-border bg-muted/30 flex items-center gap-2 rounded-md border px-3 py-2 text-xs">
          <span className="text-muted-foreground">
            {t("svnWorkspace.checkout.destination.label")}
          </span>
          {destinationName ? (
            <span className="text-foreground flex min-w-0 items-center gap-1 font-mono font-medium">
              <ArrowRight className="text-muted-foreground size-3 shrink-0" />
              <span className="truncate" title={destinationName}>
                {destinationName}
              </span>
            </span>
          ) : (
            <span className="text-muted-foreground">
              {t("svnWorkspace.checkout.destination.none")}
            </span>
          )}
        </div>

        <div className="flex items-center justify-end gap-2">
          <Button variant="outline" size="sm" onClick={reset} disabled={locked}>
            <RotateCcw className="size-3.5" />
            {t("svnWorkspace.checkout.reset")}
          </Button>
          <Button size="sm" onClick={() => void doCheckout()} disabled={locked}>
            <Download className={cn("size-3.5", busy && "animate-pulse")} />
            {busy ? t("svnWorkspace.checkout.checkingOut") : t("svnWorkspace.checkout.start")}
          </Button>
        </div>

        {busy ? (
          <div className="text-muted-foreground flex items-center gap-2 text-xs" role="status">
            <span className="inline-block size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
            {t("svnWorkspace.checkout.checkingOut")}
          </div>
        ) : null}

        {output ? (
          <div className="border-border bg-muted/30 rounded-md border">
            <div className="border-border/60 text-muted-foreground border-b px-2 py-1 text-[11px] font-medium">
              {t("svnWorkspace.checkout.output")}
            </div>
            <pre className="max-h-56 overflow-auto px-2 py-1.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
              {output}
            </pre>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default CheckoutPanel;
