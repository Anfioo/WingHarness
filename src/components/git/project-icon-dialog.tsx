import { useState, useSyncExternalStore } from "react";
import { Check, Copy, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { ProjectIconMark } from "@/components/git/project-icon";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import {
  useProjectIconDetail,
  refreshProjectIcon,
  setProjectIconSuppressed,
} from "@/hooks/use-project-icons";
import { projectIconSourceKind, summarizeProjectIconUrl } from "@/lib/project-icon-cache";
import { cn } from "@/lib/utils";

export interface ProjectIconDialogTarget {
  path: string;
  name: string;
}

let target: ProjectIconDialogTarget | null = null;
const dialogListeners = new Set<() => void>();

function subscribeDialog(listener: () => void): () => void {
  dialogListeners.add(listener);
  return () => {
    dialogListeners.delete(listener);
  };
}

function setTarget(next: ProjectIconDialogTarget | null): void {
  target = next;
  for (const listener of dialogListeners) listener();
}

/** Opens the project icon dialog for one directory. */
export function openProjectIconDialog(path: string, name: string): void {
  if (!path) return;
  setTarget({ path, name: name || path });
}

export function closeProjectIconDialog(): void {
  setTarget(null);
}

function formatTime(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

function ProjectIconDialogPanel({ target: current }: { target: ProjectIconDialogTarget }) {
  const { t } = useAppTranslation();
  const info = useProjectIconDetail(current.path);
  const [copied, setCopied] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [toggling, setToggling] = useState(false);

  const icon = info.icon;
  const shownIcon = info.suppressed ? null : icon;
  const sourceKind = projectIconSourceKind(icon?.source);
  const sourceLabel = t(`projectIcon.source.${sourceKind}`);
  const busy = refreshing || info.loading;

  let cacheText: string;
  if (icon && info.origin === "fresh") {
    cacheText = t("projectIcon.cache.fresh");
  } else if (icon && info.origin === "cache" && info.savedAt) {
    cacheText = t("projectIcon.cache.cached", { time: formatTime(info.savedAt) });
  } else if (info.loading) {
    cacheText = t("projectIcon.cache.detecting");
  } else {
    cacheText = t("projectIcon.cache.none");
  }

  const copyUrl = () => {
    if (!icon) return;
    void navigator.clipboard.writeText(icon.src).then(
      () => setCopied(true),
      (error: unknown) => {
        console.error("Failed to copy the project icon URL:", error);
        toast.error(t("projectIcon.toast.copyFailed"));
      }
    );
  };

  const refresh = async () => {
    if (busy) return;
    setRefreshing(true);
    try {
      await refreshProjectIcon(current.path);
    } finally {
      setRefreshing(false);
    }
  };

  const toggleSuppressed = async () => {
    if (toggling) return;
    setToggling(true);
    try {
      await setProjectIconSuppressed(current.path, !info.suppressed);
    } finally {
      setToggling(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) closeProjectIconDialog();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("projectIcon.dialog.title")}</DialogTitle>
          <DialogDescription>{t("projectIcon.dialog.description")}</DialogDescription>
        </DialogHeader>

        <div className="flex items-start gap-3">
          <ProjectIconMark
            name={current.name}
            icon={shownIcon}
            className="size-16"
            textClassName="text-xl"
          />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="truncate text-sm font-medium">{current.name}</p>
            <p className="text-muted-foreground font-mono text-xs break-all">{current.path}</p>
          </div>
        </div>

        <dl className="grid gap-3 text-sm">
          <div className="grid gap-1">
            <dt className="text-muted-foreground text-xs">{t("projectIcon.fields.source")}</dt>
            <dd className="flex flex-wrap items-baseline gap-1.5">
              <span>{sourceLabel}</span>
              {icon?.label ? (
                <span className="text-muted-foreground font-mono text-xs break-all">
                  {icon.label}
                </span>
              ) : null}
            </dd>
          </div>

          {icon ? (
            <div className="grid gap-1">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground text-xs">{t("projectIcon.fields.url")}</dt>
                <Button type="button" variant="ghost" size="xs" onClick={copyUrl}>
                  {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
                  {copied ? t("projectIcon.actions.copied") : t("projectIcon.actions.copyUrl")}
                </Button>
              </div>
              <dd>
                <code className="border-border bg-muted block max-h-28 overflow-auto rounded-md border px-2 py-1.5 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap select-text">
                  {summarizeProjectIconUrl(icon.src)}
                </code>
              </dd>
            </div>
          ) : null}

          <div className="grid gap-1">
            <dt className="text-muted-foreground text-xs">{t("projectIcon.fields.cache")}</dt>
            <dd className="space-y-1">
              <span>{cacheText}</span>
              {info.suppressed && icon ? (
                <p className="text-muted-foreground text-xs">{t("projectIcon.cache.hidden")}</p>
              ) : null}
            </dd>
          </div>
        </dl>

        <DialogFooter className="flex-wrap">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void refresh()}
            disabled={busy}
          >
            <RefreshCw className={cn("size-3.5", busy && "animate-spin")} />
            {busy ? t("projectIcon.actions.refreshing") : t("projectIcon.actions.refresh")}
          </Button>
          {icon ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void toggleSuppressed()}
              disabled={toggling}
            >
              {info.suppressed
                ? t("projectIcon.actions.showIcon")
                : t("projectIcon.actions.useMonogram")}
            </Button>
          ) : null}
          <Button type="button" size="sm" onClick={closeProjectIconDialog}>
            {t("projectIcon.dialog.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Mounted once per window by `WindowFrame`; renders the open dialog, if any. */
export function ProjectIconDialogHost() {
  const current = useSyncExternalStore(
    subscribeDialog,
    () => target,
    () => target
  );
  return current ? <ProjectIconDialogPanel key={current.path} target={current} /> : null;
}
