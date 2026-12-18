import { useCallback, useEffect, useMemo, useState } from "react";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { AlertTriangle, ChevronDown, Eye, EyeOff, Loader2, Plus, Trash2 } from "lucide-react";
import type { ScoopShim } from "@/commands";
import { scoopShimAdd, scoopShimRemove, scoopShimToggle, scoopShims } from "@/commands";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { messageOf } from "@/lib/scoop/diagnostics";
import { cn } from "@/lib/utils";

/**
 * The launchers in `shims`, local and global.
 *
 * Every action is a file operation: hiding renames the launcher, deleting
 * removes the files that belong to the name, and adding writes the `.shim` file
 * next to a copy of Scoop's own `shim.exe`.
 */
export function ScoopShimManager() {
  const { t } = useAppTranslation();
  const [shims, setShims] = useState<ScoopShim[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setShims(await scoopShims());
      setLoadError(null);
    } catch (failure) {
      setLoadError(messageOf(failure));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = useCallback(async (action: () => Promise<ScoopShim[]>) => {
    setBusy(true);
    setActionError(null);
    try {
      setShims(await action());
      setLoadError(null);
    } catch (failure) {
      setActionError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }, []);

  const rows = useMemo(() => {
    const list = shims ?? [];
    const needle = filter.trim().toLowerCase();
    if (!needle) return list;
    return list.filter((shim) =>
      `${shim.name} ${shim.target} ${shim.app ?? ""}`.toLowerCase().includes(needle)
    );
  }, [shims, filter]);

  const firstLoad = loading && shims === null;
  const error = actionError ?? (shims === null ? null : loadError);

  return (
    <section className="border-border flex min-h-0 flex-col gap-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">{t("scoop.diagnostics.shims.title")}</h2>
          {shims === null ? (
            firstLoad ? (
              <div className="mt-1 flex items-center gap-2">
                <Skeleton className="h-3 w-24" />
                <span className="text-muted-foreground text-xs" role="status">
                  {t("scoop.common.loading")}
                </span>
              </div>
            ) : (
              <p className="text-muted-foreground mt-1 text-xs" role="status">
                {t("scoop.status.unknown")}
              </p>
            )
          ) : (
            <p className="text-muted-foreground mt-1 text-xs tabular-nums">
              {t("scoop.diagnostics.shims.hint", { count: shims.length })}
            </p>
          )}
        </div>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => setAdding(true)}>
          <Plus />
          {t("scoop.diagnostics.shims.add")}
        </Button>
      </div>

      {error && (
        <p role="alert" className="text-foreground flex items-start gap-1.5 text-xs">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
          <span className="min-w-0 break-words">{error}</span>
          {shims !== null && loadError && (
            <Button variant="outline" size="xs" disabled={loading} onClick={() => void load()}>
              {t("scoop.common.retry")}
            </Button>
          )}
        </p>
      )}

      <Input
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        placeholder={t("scoop.diagnostics.shims.filter")}
        aria-label={t("scoop.diagnostics.shims.filter")}
        className="h-8"
      />

      <div className="border-border max-h-96 min-h-0 overflow-auto rounded-lg border">
        {firstLoad ? (
          <div aria-busy="true" className="space-y-2 p-3">
            {[0, 1].map((row) => (
              <div key={row} className="space-y-1.5">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-3 w-3/4" />
              </div>
            ))}
          </div>
        ) : loadError && shims === null ? (
          <div
            role="alert"
            className="text-foreground flex flex-col items-start gap-2 px-4 py-6 text-xs"
          >
            <span className="flex items-start gap-1.5 break-words">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
              {loadError}
            </span>
            <Button variant="outline" size="xs" disabled={loading} onClick={() => void load()}>
              {t("scoop.common.retry")}
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <div className="text-muted-foreground flex flex-col items-center gap-2 px-3 py-6 text-center text-xs">
            <p>
              {shims && shims.length > 0
                ? t("scoop.diagnostics.shims.noMatches")
                : t("scoop.diagnostics.shims.empty")}
            </p>
            {shims && shims.length > 0 ? (
              <Button variant="outline" size="xs" onClick={() => setFilter("")}>
                {t("scoop.diagnostics.clearFilter")}
              </Button>
            ) : (
              <p>{t("scoop.diagnostics.shims.emptyHint")}</p>
            )}
          </div>
        ) : (
          <ul className="divide-border divide-y">
            {rows.map((shim) => (
              <ShimRow
                key={`${shim.global ? "g" : "s"}-${shim.name}`}
                shim={shim}
                busy={busy}
                onToggle={() => void run(() => scoopShimToggle(shim.name))}
                onRemove={() => run(() => scoopShimRemove(shim.name))}
              />
            ))}
          </ul>
        )}
      </div>

      {adding && (
        <AddShimDialog
          onClose={() => setAdding(false)}
          onAdded={(next) => {
            setShims(next);
            setLoadError(null);
            setActionError(null);
          }}
        />
      )}
    </section>
  );
}

/** One launcher, with its full target and arguments available on demand. */
function ShimRow({
  shim,
  busy,
  onToggle,
  onRemove,
}: {
  shim: ScoopShim;
  busy: boolean;
  onToggle: () => void;
  onRemove: () => Promise<void>;
}) {
  const { t } = useAppTranslation();
  const [expanded, setExpanded] = useState(false);
  const visibilityLabel = shim.hidden
    ? t("scoop.diagnostics.shims.showTitle", { name: shim.name })
    : t("scoop.diagnostics.shims.hideTitle", { name: shim.name });

  return (
    <li className="flex items-start gap-2 px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-sm font-medium">{shim.name}</span>
          {shim.app ? (
            <Badge variant="secondary">{shim.app}</Badge>
          ) : (
            <Badge variant="outline">{t("scoop.diagnostics.shims.custom")}</Badge>
          )}
          {shim.global && (
            <Badge variant="outline">{t("scoop.diagnostics.shims.globalBadge")}</Badge>
          )}
          {shim.hidden && (
            <Badge variant="secondary">{t("scoop.diagnostics.shims.hiddenBadge")}</Badge>
          )}
        </div>
        <div className="mt-0.5 flex items-start gap-1">
          <div className="text-muted-foreground min-w-0 flex-1 font-mono text-xs">
            {expanded ? (
              <div className="space-y-0.5">
                <p className="break-all select-text">
                  <span className="text-foreground/80 font-sans">
                    {t("scoop.diagnostics.shims.target")}:
                  </span>{" "}
                  {shim.target}
                </p>
                {shim.args && (
                  <p className="break-all select-text">
                    <span className="text-foreground/80 font-sans">
                      {t("scoop.diagnostics.shims.args")}:
                    </span>{" "}
                    {shim.args}
                  </p>
                )}
              </div>
            ) : (
              <p className="truncate" title={`${shim.target}${shim.args ? ` ${shim.args}` : ""}`}>
                {shim.target}
                {shim.args ? ` ${shim.args}` : ""}
              </p>
            )}
          </div>
          <Button
            variant="ghost"
            size="icon-xs"
            className="shrink-0"
            aria-expanded={expanded}
            aria-label={
              expanded ? t("scoop.diagnostics.shims.collapse") : t("scoop.diagnostics.shims.expand")
            }
            title={
              expanded ? t("scoop.diagnostics.shims.collapse") : t("scoop.diagnostics.shims.expand")
            }
            onClick={() => setExpanded((value) => !value)}
          >
            <ChevronDown className={cn("transition-transform", expanded && "rotate-180")} />
          </Button>
        </div>
      </div>
      <div className="flex shrink-0 items-start gap-1">
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={busy}
          title={visibilityLabel}
          aria-label={visibilityLabel}
          onClick={onToggle}
        >
          {shim.hidden ? <EyeOff /> : <Eye />}
        </Button>
        <RemoveShimButton shim={shim.name} disabled={busy} onConfirm={onRemove} />
      </div>
    </li>
  );
}

/** Deleting a shim removes every file of that name; the confirmation says so. */
function RemoveShimButton({
  shim,
  disabled,
  onConfirm,
}: {
  shim: string;
  disabled: boolean;
  onConfirm: () => Promise<void>;
}) {
  const { t } = useAppTranslation();

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={disabled}
          title={t("scoop.diagnostics.shims.removeTitle", { name: shim })}
          aria-label={t("scoop.diagnostics.shims.removeTitle", { name: shim })}
          className="hover:bg-destructive/10 hover:text-red-600 dark:hover:text-red-400"
        >
          <Trash2 />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("scoop.diagnostics.shims.removeDialogTitle", { name: shim })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("scoop.diagnostics.shims.removeDialogBody", { name: shim })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("scoop.diagnostics.shims.removeCancel")}</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={() => void onConfirm()}
          >
            {t("scoop.diagnostics.shims.removeConfirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A shim for a file of the user's choosing, in either shims folder. */
function AddShimDialog({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: (shims: ScoopShim[]) => void;
}) {
  const { t } = useAppTranslation();
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [args, setArgs] = useState("");
  const [global, setGlobal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const browse = async () => {
    const picked = await pickFile({ multiple: false, directory: false });
    if (typeof picked === "string") setTarget(picked);
  };

  const submit = async () => {
    setBusy(true);
    try {
      onAdded(
        await scoopShimAdd({
          name: name.trim(),
          target: target.trim(),
          args: args.trim() || null,
          global,
        })
      );
      onClose();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>{t("scoop.diagnostics.shims.addTitle")}</DialogTitle>
          <DialogDescription>{t("scoop.diagnostics.shims.addHint")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="shim-name">{t("scoop.diagnostics.shims.name")}</Label>
            <Input
              id="shim-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t("scoop.diagnostics.shims.namePlaceholder")}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="shim-target">{t("scoop.diagnostics.shims.target")}</Label>
            <div className="flex gap-2">
              <Input
                id="shim-target"
                value={target}
                onChange={(event) => setTarget(event.target.value)}
                placeholder={t("scoop.diagnostics.shims.targetPlaceholder")}
                className="font-mono text-xs"
              />
              <Button variant="outline" onClick={() => void browse()}>
                {t("scoop.diagnostics.shims.browse")}
              </Button>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="shim-args">{t("scoop.diagnostics.shims.args")}</Label>
            <Input
              id="shim-args"
              value={args}
              onChange={(event) => setArgs(event.target.value)}
              placeholder={t("scoop.diagnostics.shims.argsPlaceholder")}
              className="font-mono text-xs"
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <div>
              <Label htmlFor="shim-global" className="text-sm font-medium">
                {t("scoop.diagnostics.shims.global")}
              </Label>
              <p id="shim-global-hint" className="text-muted-foreground text-xs">
                {t("scoop.diagnostics.shims.globalHint")}
              </p>
            </div>
            <Switch
              id="shim-global"
              checked={global}
              aria-describedby="shim-global-hint"
              onCheckedChange={setGlobal}
            />
          </div>

          {error && (
            <p
              id="shim-add-error"
              role="alert"
              className="text-foreground flex items-start gap-1.5 text-xs"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
              <span className="min-w-0 break-words">{error}</span>
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("scoop.diagnostics.shims.addCancel")}
          </Button>
          <Button disabled={busy || !name.trim() || !target.trim()} onClick={() => void submit()}>
            {busy && <Loader2 className="animate-spin" />}
            {t("scoop.diagnostics.shims.addConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
