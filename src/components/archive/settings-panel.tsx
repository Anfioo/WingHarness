// The archive settings form: the 7-Zip path and tool status, the double-click
// behaviour, extraction defaults and the performance knobs. Every field is a
// draft; one Save button writes the whole patch, so a half-made change is never
// persisted and a rejected save leaves the draft on screen.

import { useEffect, useId, useRef, useState } from "react";
import { open as pickPath } from "@tauri-apps/plugin-dialog";
import { CircleAlert, FolderOpen, RefreshCw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import type { ArchiveDoubleClickMode, ArchiveSettings } from "@/commands";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useArchiveSettings } from "@/hooks/use-archive-settings";
import { cn } from "@/lib/utils";
import { ArchiveIntegrationSection } from "./integration-section";

const DOUBLE_CLICK_MODES: ArchiveDoubleClickMode[] = ["extract-sibling", "extract-to", "enqueue"];

/** The frozen i18n keys spell these camelCase; the wire values are kebab-case. */
const MODE_LABEL_KEY: Record<ArchiveDoubleClickMode, string> = {
  "extract-sibling": "extractSibling",
  "extract-to": "extractTo",
  enqueue: "enqueue",
};

const MIN_CONCURRENCY = 1;
const MAX_CONCURRENCY = 4;
const MIN_LEVEL = 1;
const MAX_LEVEL = 9;
const MIN_THREADS = 1;
const MAX_THREADS = 256;

type SettingsDraft = {
  toolPath: string;
  doubleClickMode: ArchiveDoubleClickMode;
  extractToDirectory: string;
  nestedExtraction: boolean;
  flattenSingleSubdir: boolean;
  openAfterExtract: boolean;
  keepWindowOpen: boolean;
  minimizeToTray: boolean;
  lowPriority: boolean;
  deleteAfterExtract: boolean;
  /** Numeric fields stay strings so a half-typed value never reaches state. */
  concurrency: string;
  compressionLevel: string;
  threads: string;
};

function draftFrom(settings: ArchiveSettings): SettingsDraft {
  return {
    toolPath: settings.toolPath ?? "",
    doubleClickMode: settings.doubleClickMode,
    extractToDirectory: settings.extractToDirectory ?? "",
    nestedExtraction: settings.nestedExtraction,
    flattenSingleSubdir: settings.flattenSingleSubdir,
    openAfterExtract: settings.openAfterExtract,
    keepWindowOpen: settings.keepWindowOpen,
    minimizeToTray: settings.minimizeToTray,
    lowPriority: settings.lowPriority,
    deleteAfterExtract: settings.deleteAfterExtract,
    concurrency: String(settings.concurrency),
    compressionLevel: String(settings.compressionLevel),
    threads: settings.threads === null ? "" : String(settings.threads),
  };
}

/** Clamp a text field to its range, falling back to the stored value. */
function clampField(raw: string, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function ArchiveSettingsPanel() {
  const { t } = useAppTranslation();
  const { settings, tool, loading, error, save, reprobe } = useArchiveSettings();
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [savingMode, setSavingMode] = useState<"save" | "reprobe" | null>(null);
  const [saveTick, setSaveTick] = useState(0);
  const handledSave = useRef(0);

  const toolId = useId();
  const toolPendingId = useId();
  const directoryId = useId();
  const nestedId = useId();
  const flattenId = useId();
  const openAfterExtractId = useId();
  const keepWindowOpenId = useId();
  const minimizeToTrayId = useId();
  const lowPriorityId = useId();
  const deleteAfterExtractId = useId();
  const concurrencyId = useId();
  const levelId = useId();
  const threadsId = useId();

  useEffect(() => {
    setDraft(settings ? draftFrom(settings) : null);
  }, [settings]);

  // `save` reports through the hook's `error`; the tick marks the attempt so a
  // repeated failure still surfaces a second toast.
  useEffect(() => {
    if (saveTick === 0 || handledSave.current === saveTick) return;
    handledSave.current = saveTick;
    if (error) toast.error(t(error));
    else toast.success(t("archive.settings.saved"));
  }, [saveTick, error, t]);

  const update = (patch: Partial<SettingsDraft>) => {
    setDraft((current) => (current ? { ...current, ...patch } : current));
  };

  const buildPatch = (current: SettingsDraft): Partial<ArchiveSettings> => ({
    toolPath: current.toolPath.trim() === "" ? null : current.toolPath.trim(),
    doubleClickMode: current.doubleClickMode,
    extractToDirectory:
      current.extractToDirectory.trim() === "" ? null : current.extractToDirectory.trim(),
    nestedExtraction: current.nestedExtraction,
    flattenSingleSubdir: current.flattenSingleSubdir,
    openAfterExtract: current.openAfterExtract,
    keepWindowOpen: current.keepWindowOpen,
    minimizeToTray: current.minimizeToTray,
    lowPriority: current.lowPriority,
    deleteAfterExtract: current.deleteAfterExtract,
    concurrency: clampField(
      current.concurrency,
      settings?.concurrency ?? 2,
      MIN_CONCURRENCY,
      MAX_CONCURRENCY
    ),
    compressionLevel: clampField(
      current.compressionLevel,
      settings?.compressionLevel ?? 5,
      MIN_LEVEL,
      MAX_LEVEL
    ),
    threads:
      current.threads.trim() === ""
        ? null
        : clampField(current.threads, MIN_THREADS, MIN_THREADS, MAX_THREADS),
  });

  const onSave = async () => {
    if (!draft || savingMode !== null) return;
    setSavingMode("save");
    await save(buildPatch(draft));
    setSavingMode(null);
    setSaveTick((value) => value + 1);
  };

  const browseTool = async () => {
    let picked: string | null = null;
    try {
      picked = await pickPath({
        multiple: false,
        filters: [{ name: "7z", extensions: ["exe"] }],
      });
    } catch (failure) {
      console.error("Failed to open the 7-Zip file picker:", failure);
      return;
    }
    if (typeof picked === "string") update({ toolPath: picked });
  };

  const browseDirectory = async () => {
    let picked: string | null = null;
    try {
      picked = await pickPath({ directory: true });
    } catch (failure) {
      console.error("Failed to open the destination picker:", failure);
      return;
    }
    if (typeof picked === "string") update({ extractToDirectory: picked });
  };

  // Detection reads the stored path, so the action saves the whole draft and
  // only detects again when that save succeeded.
  const saveAndReprobe = async () => {
    if (!draft || savingMode !== null) return;
    setSavingMode("reprobe");
    const saved = await save(buildPatch(draft));
    if (saved) await reprobe();
    setSavingMode(null);
    setSaveTick((value) => value + 1);
  };

  const toolPathDirty =
    draft !== null && draft.toolPath.trim() !== (settings?.toolPath ?? "").trim();
  const toolReady = tool !== null && tool.path !== null && tool.minimumOk;
  const toolLabel =
    tool === null
      ? null
      : tool.path === null
        ? t("archive.tool.missing")
        : toolReady
          ? t("archive.tool.ready")
          : t("archive.errors.tool-unavailable");

  return (
    <div className="w-full min-w-0 space-y-5">
      {error && (
        <p className="text-foreground flex items-start gap-1.5 text-sm" role="alert">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 break-words">{t(error)}</span>
        </p>
      )}

      {loading && draft === null ? (
        <div className="space-y-3">
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className="h-10 w-full" />
          ))}
        </div>
      ) : (
        draft && (
          <>
            <div className="space-y-2">
              <Label htmlFor={toolId}>{t("archive.settings.toolPath")}</Label>
              <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
                <Input
                  id={toolId}
                  value={draft.toolPath}
                  placeholder={t("archive.settings.autoDetect")}
                  aria-describedby={toolPathDirty ? toolPendingId : undefined}
                  onChange={(event) => update({ toolPath: event.target.value })}
                  className="min-w-0 flex-1 font-mono text-xs"
                />
                <Button type="button" variant="outline" onClick={() => void browseTool()}>
                  <FolderOpen />
                  {t("archive.settings.browse")}
                </Button>
              </div>
              {toolPathDirty && (
                <p id={toolPendingId} className="text-foreground flex items-center gap-1 text-xs">
                  <CircleAlert aria-hidden="true" className="size-3.5 shrink-0" />
                  {t("archive.settings.toolPathPending")}
                </p>
              )}

              <div className="rounded-md border p-3 text-sm">
                {tool === null ? (
                  <Skeleton className="h-4 w-40" />
                ) : (
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          toolReady ? "bg-emerald-500" : "bg-destructive"
                        )}
                      />
                      <span className="font-medium">{toolLabel}</span>
                    </div>
                    {tool.version && (
                      <p className="text-muted-foreground text-xs">
                        {t("archive.tool.version", { version: tool.version })}
                      </p>
                    )}
                    {tool.path && (
                      <p
                        className="text-muted-foreground truncate font-mono text-xs"
                        title={tool.path}
                      >
                        {t("archive.tool.path")}: {tool.path}
                      </p>
                    )}
                    {tool.source && (
                      <p className="text-muted-foreground text-xs">
                        {t(`archive.tool.source.${tool.source}`)}
                      </p>
                    )}
                    {!tool.minimumOk && <p className="text-xs">{t("archive.tool.installGuide")}</p>}
                  </div>
                )}
              </div>
            </div>

            <Separator />

            <div className="space-y-2">
              <span className="text-sm font-medium">{t("archive.settings.doubleClickMode")}</span>
              <RadioGroup
                value={draft.doubleClickMode}
                onValueChange={(value) =>
                  update({ doubleClickMode: value as ArchiveDoubleClickMode })
                }
                aria-label={t("archive.settings.doubleClickMode")}
              >
                {DOUBLE_CLICK_MODES.map((mode) => {
                  const id = `archive-mode-${mode}`;
                  return (
                    <div key={mode} className="flex items-center gap-2">
                      <RadioGroupItem value={mode} id={id} />
                      <Label htmlFor={id}>
                        {t(`archive.settings.modes.${MODE_LABEL_KEY[mode]}`)}
                      </Label>
                    </div>
                  );
                })}
              </RadioGroup>
            </div>

            {draft.doubleClickMode === "extract-to" && (
              <div className="space-y-2">
                <Label htmlFor={directoryId}>{t("archive.settings.extractToDirectory")}</Label>
                <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
                  <Input
                    id={directoryId}
                    readOnly
                    value={draft.extractToDirectory}
                    placeholder={t("archive.settings.autoDetect")}
                    className="min-w-0 flex-1 font-mono text-xs"
                  />
                  <Button type="button" variant="outline" onClick={() => void browseDirectory()}>
                    <FolderOpen />
                    {t("archive.settings.browse")}
                  </Button>
                </div>
                <p className="text-muted-foreground text-xs">
                  {t("archive.settings.extractToDirectoryHint")}
                </p>
              </div>
            )}

            <Separator />

            <div className="flex items-center justify-between gap-3">
              <Label htmlFor={nestedId}>{t("archive.settings.nested")}</Label>
              <Switch
                id={nestedId}
                checked={draft.nestedExtraction}
                onCheckedChange={(checked) => update({ nestedExtraction: checked })}
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor={flattenId}>{t("archive.settings.flatten")}</Label>
              <Switch
                id={flattenId}
                checked={draft.flattenSingleSubdir}
                onCheckedChange={(checked) => update({ flattenSingleSubdir: checked })}
              />
            </div>

            <Separator />

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor={openAfterExtractId}>{t("archive.progress.openAfterExtract")}</Label>
                <Switch
                  id={openAfterExtractId}
                  checked={draft.openAfterExtract}
                  onCheckedChange={(checked) => update({ openAfterExtract: checked })}
                />
              </div>
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor={keepWindowOpenId}>{t("archive.progress.keepWindowOpen")}</Label>
                <Switch
                  id={keepWindowOpenId}
                  checked={draft.keepWindowOpen}
                  onCheckedChange={(checked) => update({ keepWindowOpen: checked })}
                />
              </div>
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor={minimizeToTrayId}>{t("archive.progress.minimizeToTray")}</Label>
                <Switch
                  id={minimizeToTrayId}
                  checked={draft.minimizeToTray}
                  onCheckedChange={(checked) => update({ minimizeToTray: checked })}
                />
              </div>
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor={lowPriorityId}>{t("archive.progress.lowPriority")}</Label>
                <Switch
                  id={lowPriorityId}
                  checked={draft.lowPriority}
                  onCheckedChange={(checked) => update({ lowPriority: checked })}
                />
              </div>
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor={deleteAfterExtractId}>
                  {t("archive.progress.deleteAfterExtract")}
                </Label>
                <Switch
                  id={deleteAfterExtractId}
                  checked={draft.deleteAfterExtract}
                  onCheckedChange={(checked) => update({ deleteAfterExtract: checked })}
                />
              </div>
            </div>

            <Separator />

            <div className="space-y-4">
              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                <Label htmlFor={concurrencyId}>{t("archive.settings.concurrency")}</Label>
                <Input
                  id={concurrencyId}
                  type="number"
                  inputMode="numeric"
                  min={MIN_CONCURRENCY}
                  max={MAX_CONCURRENCY}
                  value={draft.concurrency}
                  onChange={(event) => update({ concurrency: event.target.value })}
                  className="w-full sm:w-24"
                />
              </div>
              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                <Label htmlFor={levelId}>{t("archive.settings.compressionLevel")}</Label>
                <Input
                  id={levelId}
                  type="number"
                  inputMode="numeric"
                  min={MIN_LEVEL}
                  max={MAX_LEVEL}
                  value={draft.compressionLevel}
                  onChange={(event) => update({ compressionLevel: event.target.value })}
                  className="w-full sm:w-24"
                />
              </div>
              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                <Label htmlFor={threadsId}>{t("archive.compress.threads")}</Label>
                <Input
                  id={threadsId}
                  type="number"
                  inputMode="numeric"
                  min={MIN_THREADS}
                  max={MAX_THREADS}
                  value={draft.threads}
                  placeholder={t("archive.compress.threadsHint")}
                  onChange={(event) => update({ threads: event.target.value })}
                  className="w-full sm:w-24"
                />
              </div>
            </div>

            <Separator />

            <ArchiveIntegrationSection />
          </>
        )
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          disabled={!draft || savingMode !== null}
          onClick={() => void onSave()}
        >
          {savingMode === "save" ? t("archive.settings.saving") : t("archive.settings.save")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!draft || savingMode !== null}
          onClick={() => void saveAndReprobe()}
        >
          <RefreshCw className={cn(savingMode === "reprobe" && "motion-safe:animate-spin")} />
          {savingMode === "reprobe"
            ? t("archive.settings.reprobing")
            : t("archive.settings.saveAndReprobe")}
        </Button>
      </div>
    </div>
  );
}
