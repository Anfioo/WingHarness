// The compression dialog: sources, format, level, threads, an optional
// one-shot password and the output path. The engine validates again, but the
// dialog disables Submit for every shape it already knows 7-Zip will refuse,
// so the reason is visible before the task reaches the queue.

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { open as pickPath, save as savePath } from "@tauri-apps/plugin-dialog";
import { FolderOpen, FolderPlus, Plus, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { archiveErrorKey, type ArchiveCompressRequest } from "@/commands";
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
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useArchiveSettings } from "@/hooks/use-archive-settings";
import { useArchiveTasks } from "@/hooks/use-archive-tasks";
import { useArchiveUi } from "@/hooks/use-archive-ui";

type CompressFormat = "7z" | "zip" | "tar" | "gz" | "bz2" | "xz";

const FORMATS: CompressFormat[] = ["7z", "zip", "tar", "gz", "bz2", "xz"];

/** The frozen i18n keys spell the two stream formats out in full. */
const FORMAT_LABEL_KEY: Record<CompressFormat, string> = {
  "7z": "7z",
  zip: "zip",
  tar: "tar",
  gz: "gzip",
  bz2: "bzip2",
  xz: "xz",
};

/** The one suffix each format claims; the backend's own table matches this. */
const FORMAT_SUFFIX: Record<CompressFormat, string> = {
  "7z": ".7z",
  zip: ".zip",
  tar: ".tar",
  gz: ".gz",
  bz2: ".bz2",
  xz: ".xz",
};

/** GZIP, BZIP2 and XZ are single streams: exactly one input, no password. */
const STREAM_FORMATS = new Set<CompressFormat>(["gz", "bz2", "xz"]);

/** The engine builds one archive per task, so a TAR+stream name is refused. */
const COMPOUND_SUFFIXES = [".tar.gz", ".tgz", ".tar.bz2", ".tbz2", ".tar.xz", ".txz"];

const MIN_LEVEL = 1;
const MAX_LEVEL = 9;
const MIN_THREADS = 1;
const MAX_THREADS = 256;

function acceptsPassword(format: CompressFormat): boolean {
  return format === "7z" || format === "zip";
}

function clampField(raw: string, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function splitPath(path: string): { dir: string; name: string } {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  if (index === -1) return { dir: "", name: trimmed };
  let dir = trimmed.slice(0, index);
  if (dir.length === 2 && dir[1] === ":") dir = `${dir}\\`;
  return { dir, name: trimmed.slice(index + 1) };
}

function joinPath(dir: string, name: string): string {
  if (!dir) return name;
  const separator = dir.includes("\\") ? "\\" : "/";
  return `${dir.replace(/[\\/]+$/, "")}${separator}${name}`;
}

/** The trailing segment of a source path, used to name its remove button. */
function baseName(path: string): string {
  return splitPath(path).name || path;
}

/**
 * The same name the engine derives: the first input's file name plus the
 * format's suffix, or `archive.<suffix>` for several inputs.
 */
function derivedOutput(sources: string[], format: CompressFormat): string {
  if (sources.length === 0) return "";
  const suffix = FORMAT_SUFFIX[format];
  const { dir, name } = splitPath(sources[0]);
  const file = sources.length > 1 ? `archive${suffix}` : `${name}${suffix}`;
  return joinPath(dir, file);
}

function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} role="alert" className="text-foreground flex items-start gap-1.5 text-xs">
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

export function ArchiveCompressDialog() {
  const { compressOpen, closeCompress } = useArchiveUi();

  return (
    <Dialog
      open={compressOpen}
      onOpenChange={(open) => {
        if (!open) closeCompress();
      }}
    >
      <DialogContent className="flex max-h-[85vh] flex-col gap-4 overflow-hidden sm:max-w-lg">
        <CompressForm />
      </DialogContent>
    </Dialog>
  );
}

/**
 * The dialog body. It lives inside the dialog content, so the password lives
 * only while the dialog is mounted and is gone the moment it closes.
 */
function CompressForm() {
  const { t } = useAppTranslation();
  const { enqueueCompress } = useArchiveTasks();
  const { settings } = useArchiveSettings();
  const { compressPaths, closeCompress } = useArchiveUi();

  const [sources, setSources] = useState<string[]>(compressPaths);
  const [format, setFormat] = useState<CompressFormat>("7z");
  const [level, setLevel] = useState(String(settings?.compressionLevel ?? 5));
  const [threads, setThreads] = useState(settings?.threads == null ? "" : String(settings.threads));
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  // `null` shows the derived path; typing or browsing pins an explicit one.
  const [outputDraft, setOutputDraft] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const initialized = useRef(false);

  const formatId = useId();
  const formatHelpId = useId();
  const formatErrorId = useId();
  const levelId = useId();
  const threadsId = useId();
  const passwordId = useId();
  const passwordHintId = useId();
  const confirmId = useId();
  const confirmErrorId = useId();
  const outputId = useId();
  const outputHelpId = useId();
  const outputErrorId = useId();
  const submitErrorId = useId();

  // The settings document may still be loading when the dialog opens; adopt
  // its defaults once, unless the user already touched them.
  useEffect(() => {
    if (initialized.current || !settings) return;
    initialized.current = true;
    setLevel(String(settings.compressionLevel));
    setThreads(settings.threads === null ? "" : String(settings.threads));
  }, [settings]);

  const defaultOutput = useMemo(() => derivedOutput(sources, format), [sources, format]);
  const output = outputDraft ?? defaultOutput;
  const trimmedOutput = output.trim();
  const lowerOutput = trimmedOutput.toLowerCase();

  const stream = STREAM_FORMATS.has(format);
  const streamMulti = stream && sources.length > 1;
  const compound = COMPOUND_SUFFIXES.some((suffix) => lowerOutput.endsWith(suffix));
  const suffixOk = trimmedOutput === "" || lowerOutput.endsWith(FORMAT_SUFFIX[format]);
  const passwordMismatch = acceptsPassword(format) && password.length > 0 && password !== confirm;

  const formatError = streamMulti ? t("archive.compress.streamSingle") : null;
  const outputError = compound
    ? t("archive.compress.outputCompound", { suffixes: COMPOUND_SUFFIXES.join(", ") })
    : !suffixOk
      ? t("archive.compress.outputExpected", { suffix: FORMAT_SUFFIX[format] })
      : null;

  const canSubmit =
    sources.length > 0 && !streamMulti && !compound && suffixOk && !passwordMismatch && !submitting;

  const addPaths = (paths: string[]) => {
    if (paths.length === 0) return;
    setSources((current) => Array.from(new Set([...current, ...paths])));
  };

  const addFiles = async () => {
    let picked: string | string[] | null = null;
    try {
      picked = await pickPath({ multiple: true });
    } catch (failure) {
      console.error("Failed to open the compression file picker:", failure);
      return;
    }
    if (!picked) return;
    addPaths(Array.isArray(picked) ? picked : [picked]);
  };

  const addFolder = async () => {
    let picked: string | string[] | null = null;
    try {
      picked = await pickPath({ directory: true, multiple: true });
    } catch (failure) {
      console.error("Failed to open the compression folder picker:", failure);
      return;
    }
    if (!picked) return;
    addPaths(Array.isArray(picked) ? picked : [picked]);
  };

  const removeSource = (index: number) => {
    setSources((current) => current.filter((_, position) => position !== index));
  };

  const changeFormat = (value: string) => {
    const next = value as CompressFormat;
    setFormat(next);
    // The suffix changed, so the derived name starts over.
    setOutputDraft(null);
    if (!acceptsPassword(next)) {
      setPassword("");
      setConfirm("");
    }
  };

  const browseOutput = async () => {
    let picked: string | null = null;
    try {
      picked = await savePath({
        defaultPath: output,
        filters: [
          {
            name: t(`archive.compress.formats.${FORMAT_LABEL_KEY[format]}`),
            extensions: [FORMAT_SUFFIX[format].slice(1)],
          },
        ],
      });
    } catch (failure) {
      console.error("Failed to open the output file picker:", failure);
      return;
    }
    if (picked) setOutputDraft(picked);
  };

  const submit = async () => {
    if (!canSubmit) return;
    const request: ArchiveCompressRequest = {
      format,
      output: trimmedOutput === "" ? null : trimmedOutput,
      password: acceptsPassword(format) && password.length > 0 ? password : null,
      level: clampField(level, settings?.compressionLevel ?? 5, MIN_LEVEL, MAX_LEVEL),
      threads:
        threads.trim() === "" ? null : clampField(threads, MIN_THREADS, MIN_THREADS, MAX_THREADS),
    };
    setSubmitting(true);
    setSubmitError(null);
    try {
      await enqueueCompress(sources, request);
      closeCompress();
      toast.success(t("archive.toast.added", { count: 1 }));
    } catch (failure) {
      setSubmitError(t(archiveErrorKey(failure)));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      className="flex min-h-0 flex-1 flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <DialogHeader className="shrink-0">
        <DialogTitle>{t("archive.compress.title")}</DialogTitle>
      </DialogHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => void addFiles()}>
              <Plus />
              {t("archive.compress.addFiles")}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => void addFolder()}>
              <FolderPlus />
              {t("archive.compress.addFolder")}
            </Button>
          </div>
          {sources.length === 0 ? (
            <p className="text-muted-foreground text-xs">{t("archive.compress.noSources")}</p>
          ) : (
            <ul className="space-y-0.5 rounded-md border p-1.5">
              {sources.map((path, index) => (
                <li key={`${path}-${index}`} className="flex min-w-0 items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate font-mono text-xs" title={path}>
                    {path}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("archive.compress.removeSource", { name: baseName(path) })}
                    onClick={() => removeSource(index)}
                  >
                    <X />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor={formatId}>{t("archive.compress.format")}</Label>
            <Select value={format} onValueChange={changeFormat}>
              <SelectTrigger
                id={formatId}
                className="w-full"
                aria-invalid={formatError ? true : undefined}
                aria-describedby={formatError ? `${formatHelpId} ${formatErrorId}` : formatHelpId}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FORMATS.map((value) => (
                  <SelectItem key={value} value={value}>
                    {t(`archive.compress.formats.${FORMAT_LABEL_KEY[value]}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p id={formatHelpId} className="text-muted-foreground text-xs">
              {t("archive.compress.formatHint")}
            </p>
            {formatError && <FieldError id={formatErrorId}>{formatError}</FieldError>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={levelId}>{t("archive.compress.level")}</Label>
            <Input
              id={levelId}
              type="number"
              inputMode="numeric"
              min={MIN_LEVEL}
              max={MAX_LEVEL}
              value={level}
              onChange={(event) => setLevel(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={threadsId}>{t("archive.compress.threads")}</Label>
            <Input
              id={threadsId}
              type="number"
              inputMode="numeric"
              min={MIN_THREADS}
              max={MAX_THREADS}
              value={threads}
              placeholder={t("archive.compress.threadsHint")}
              onChange={(event) => setThreads(event.target.value)}
            />
          </div>
        </div>

        {acceptsPassword(format) && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={passwordId}>{t("archive.compress.password")}</Label>
              <Input
                id={passwordId}
                type="password"
                autoComplete="new-password"
                value={password}
                aria-describedby={passwordHintId}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={confirmId}>{t("archive.compress.confirmPassword")}</Label>
              <Input
                id={confirmId}
                type="password"
                autoComplete="new-password"
                value={confirm}
                aria-invalid={passwordMismatch ? true : undefined}
                aria-describedby={passwordMismatch ? confirmErrorId : undefined}
                onChange={(event) => setConfirm(event.target.value)}
              />
              {passwordMismatch && (
                <FieldError id={confirmErrorId}>
                  {t("archive.compress.passwordMismatch")}
                </FieldError>
              )}
            </div>
            <p id={passwordHintId} className="text-muted-foreground text-xs sm:col-span-2">
              {t("archive.compress.passwordHint")}
            </p>
          </div>
        )}

        <div className="space-y-1.5">
          <Label htmlFor={outputId}>{t("archive.compress.output")}</Label>
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
            <Input
              id={outputId}
              value={output}
              aria-invalid={outputError ? true : undefined}
              aria-describedby={outputError ? `${outputHelpId} ${outputErrorId}` : outputHelpId}
              onChange={(event) =>
                setOutputDraft(event.target.value.trim() === "" ? null : event.target.value)
              }
              className="min-w-0 flex-1 font-mono text-xs"
            />
            <Button
              type="button"
              variant="outline"
              className="shrink-0"
              onClick={() => void browseOutput()}
            >
              <FolderOpen />
              {t("archive.settings.browse")}
            </Button>
          </div>
          <p id={outputHelpId} className="text-muted-foreground text-xs">
            {t("archive.compress.outputHint", { suffix: FORMAT_SUFFIX[format] })}
          </p>
          {outputError && <FieldError id={outputErrorId}>{outputError}</FieldError>}
        </div>
      </div>

      {submitError && <FieldError id={submitErrorId}>{submitError}</FieldError>}

      <DialogFooter className="shrink-0">
        <Button type="button" variant="outline" onClick={closeCompress}>
          {t("archive.tasks.cancel")}
        </Button>
        <Button type="submit" disabled={!canSubmit}>
          {submitting ? t("archive.compress.submitting") : t("archive.compress.submit")}
        </Button>
      </DialogFooter>
    </form>
  );
}
