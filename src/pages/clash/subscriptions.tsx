import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, Loader2, Plus, RefreshCw, Rss, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import {
  clashApply,
  clashProfileSelect,
  clashSubscriptionAdd,
  clashSubscriptionList,
  clashSubscriptionRemove,
  clashSubscriptionUpdate,
  type ClashProfile,
  type ClashSubscription,
} from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { Empty, ErrorNote, IconButton, Loading, StaleNote, errorText, formatBytes } from "./shared";

/** The host a link points at; the whole URL when it is not a URL at all. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function date(seconds: number | null): string {
  if (!seconds) return "";
  const value = new Date(seconds * 1000);
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${value.getFullYear()}-${month}-${day}`;
}

/** `3小时前` / `3 hours ago`, in the page's own language. */
function elapsed(seconds: number, locale: string, justNow: string): string {
  const minutes = Math.round((seconds * 1000 - Date.now()) / 60000);
  if (Math.abs(minutes) < 1) return justNow;
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (Math.abs(minutes) < 60) return format.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return format.format(hours, "hour");
  const days = Math.round(hours / 24);
  if (Math.abs(days) < 30) return format.format(days, "day");
  const months = Math.round(days / 30);
  if (Math.abs(months) < 12) return format.format(months, "month");
  return format.format(Math.round(months / 12), "year");
}

export function SubscriptionsTab({
  activeProfile,
  profiles,
  profilesKnown,
  refresh,
}: {
  activeProfile: string | null;
  profiles: ClashProfile[];
  /** False while the summary has not delivered the profile list yet. */
  profilesKnown: boolean;
  refresh: () => Promise<void>;
}) {
  const { t } = useAppTranslation();

  const [items, setItems] = useState<ClashSubscription[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [activating, setActivating] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ name: "", url: "" });
  const [addError, setAddError] = useState<string | null>(null);
  const addingRef = useRef(false);
  const [pendingDelete, setPendingDelete] = useState<ClashSubscription | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const addTriggerRef = useRef<HTMLElement | null>(null);
  const deleteTriggerRef = useRef<HTMLElement | null>(null);
  const nameId = useId();
  const urlId = useId();
  const hintId = useId();
  const addErrorId = useId();

  // Every subscription owns the profile its download lands in; whatever is left
  // was created or imported by hand and no link will ever overwrite it.
  const local = useMemo(() => {
    const remote = new Set((items ?? []).map((item) => item.profile));
    return profiles.filter((profile) => !remote.has(profile.id));
  }, [items, profiles]);

  const load = useCallback(async () => {
    try {
      setItems(await clashSubscriptionList());
      setLoadError(null);
      setUpdatedAt(Date.now());
    } catch (error) {
      console.error("Failed to load subscriptions:", error);
      // Keep an existing list and show the failure in the empty state.
      setLoadError(errorText(error));
    }
  }, []);

  const reload = useCallback(async () => {
    await load();
    await refresh();
  }, [load, refresh]);

  useEffect(() => {
    void load();
  }, [load]);

  const update = useCallback(
    async (item: ClashSubscription) => {
      setBusy(item.name);
      try {
        await clashSubscriptionUpdate(item.name);
        // Downloading into the profile that is in force is a switch in all but
        // name: without a compile the core keeps routing on the old file.
        if (item.profile === activeProfile) {
          await clashApply(true);
        }
        toast.success(t("clash.subs.updated", { name: item.name }));
      } catch (error) {
        toast.error(errorText(error));
      } finally {
        setBusy(null);
        await load();
        await refresh();
      }
    },
    [activeProfile, load, refresh, t]
  );

  const submit = useCallback(async () => {
    if (addingRef.current) return;
    const name = draft.name.trim();
    const url = draft.url.trim();
    if (!name || !url) {
      setAddError(t("clash.prompts.required"));
      return;
    }
    addingRef.current = true;
    setBusy("add");
    setAddError(null);
    try {
      const created = await clashSubscriptionAdd(name, url);
      setAdding(false);
      setDraft({ name: "", url: "" });
      setBusy(null);
      await load();
      await update(created);
    } catch (error) {
      // Leave the dialog open with the draft intact so it can be corrected.
      setAddError(errorText(error));
      setBusy(null);
    } finally {
      addingRef.current = false;
    }
  }, [draft, load, t, update]);

  const remove = useCallback(async () => {
    if (!pendingDelete || deleteBusy) return;
    const target = pendingDelete;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await clashSubscriptionRemove(target.name);
      setPendingDelete(null);
      toast.success(t("clash.messages.deleted"));
      await load();
      await refresh();
    } catch (error) {
      setDeleteError(errorText(error));
    } finally {
      setDeleteBusy(false);
    }
  }, [deleteBusy, load, pendingDelete, refresh, t]);

  const activateProfile = useCallback(
    async (id: string) => {
      const previous = activeProfile;
      setActivating(id);
      try {
        // Selecting only records the choice; the switch is not real until the
        // profile is compiled into run/config.yaml and reloaded.
        await clashProfileSelect(id);
        await clashApply(true);
        toast.success(t("clash.messages.applied"));
      } catch (error) {
        // Leave the profile that is actually in force selected when the new one
        // fails to compile, so the page does not claim a switch that never ran.
        if (previous && previous !== id) {
          await clashProfileSelect(previous).catch(() => undefined);
        }
        toast.error(errorText(error));
      } finally {
        setActivating(null);
        await refresh();
      }
    },
    [activeProfile, refresh, t]
  );

  const remote = items ?? [];
  const loaded = items !== null;
  const allEmpty = loaded && profilesKnown && remote.length === 0 && local.length === 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <div className="text-muted-foreground min-w-0 flex-1 text-xs">{t("clash.subs.hint")}</div>
        {loadError && loaded && <StaleNote updatedAt={updatedAt} error={loadError} />}
        <Button size="sm" variant="outline" onClick={() => void reload()}>
          <RefreshCw aria-hidden="true" className="size-3.5" />
          {t("clash.actions.refresh")}
        </Button>
        <Button
          size="sm"
          onClick={(event) => {
            addTriggerRef.current = event.currentTarget;
            setAddError(null);
            setAdding(true);
          }}
        >
          <Plus aria-hidden="true" className="size-3.5" />
          {t("clash.subs.add")}
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {!loaded && loadError ? (
          <Empty
            icon={Rss}
            text={loadError}
            action={
              <Button size="sm" variant="outline" onClick={() => void reload()}>
                {t("clash.actions.retry")}
              </Button>
            }
          />
        ) : allEmpty ? (
          <Empty icon={Rss} text={t("clash.subs.empty")} />
        ) : (
          <div className="flex flex-col gap-3 p-2.5">
            <section className="flex flex-col gap-2">
              <GroupHeader label={t("clash.subs.remote")} count={loaded ? remote.length : null} />
              {!loaded ? (
                <Loading text={t("clash.subs.loading")} />
              ) : remote.length === 0 ? (
                <InlineEmpty text={t("clash.subs.emptyRemote")} />
              ) : (
                remote.map((item) => (
                  <SubscriptionCard
                    key={item.name}
                    item={item}
                    active={activeProfile === item.profile}
                    busy={busy === item.name}
                    activating={activating === item.profile}
                    disabled={busy !== null || activating !== null}
                    onUpdate={() => void update(item)}
                    onActivate={() => void activateProfile(item.profile)}
                    onDelete={() => {
                      deleteTriggerRef.current =
                        document.activeElement instanceof HTMLElement
                          ? document.activeElement
                          : null;
                      setDeleteError(null);
                      setPendingDelete(item);
                    }}
                  />
                ))
              )}
            </section>

            <section className="flex flex-col gap-2">
              <GroupHeader
                label={t("clash.subs.local")}
                count={profilesKnown ? local.length : null}
              />
              {!profilesKnown ? (
                <Loading text={t("clash.subs.loadingProfiles")} />
              ) : local.length === 0 ? (
                <InlineEmpty text={t("clash.subs.emptyLocal")} />
              ) : (
                local.map((profile) => (
                  <LocalCard
                    key={profile.id}
                    profile={profile}
                    active={activeProfile === profile.id}
                    activating={activating === profile.id}
                    disabled={busy !== null || activating !== null}
                    onActivate={() => void activateProfile(profile.id)}
                  />
                ))
              )}
            </section>
          </div>
        )}
      </div>

      <Dialog
        open={adding}
        onOpenChange={(open) => {
          if (open || busy === "add") return;
          setAdding(false);
          setDraft({ name: "", url: "" });
          setAddError(null);
        }}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = addTriggerRef.current;
            addTriggerRef.current = null;
            if (trigger?.isConnected) trigger.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle className="pe-8">{t("clash.subs.add")}</DialogTitle>
            <DialogDescription id={hintId}>{t("clash.subs.addHint")}</DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <div className="grid gap-3">
              <div className="space-y-1.5">
                <Label htmlFor={nameId}>{t("clash.subs.nameLabel")}</Label>
                <Input
                  id={nameId}
                  autoFocus
                  placeholder={t("clash.subs.namePlaceholder")}
                  value={draft.name}
                  disabled={busy === "add"}
                  aria-invalid={addError ? true : undefined}
                  aria-describedby={addError ? `${hintId} ${addErrorId}` : hintId}
                  onChange={(event) => {
                    setDraft((prev) => ({ ...prev, name: event.target.value }));
                    if (addError) setAddError(null);
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={urlId}>{t("clash.subs.urlLabel")}</Label>
                <Input
                  id={urlId}
                  inputMode="url"
                  placeholder="https://…"
                  value={draft.url}
                  disabled={busy === "add"}
                  aria-invalid={addError ? true : undefined}
                  aria-describedby={addError ? `${hintId} ${addErrorId}` : hintId}
                  onChange={(event) => {
                    setDraft((prev) => ({ ...prev, url: event.target.value }));
                    if (addError) setAddError(null);
                  }}
                />
              </div>
              {addError && (
                <p
                  id={addErrorId}
                  role="alert"
                  className="text-foreground flex items-start gap-1.5 text-sm"
                >
                  <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0 break-words">{addError}</span>
                </p>
              )}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy === "add"}
                onClick={() => {
                  setAdding(false);
                  setDraft({ name: "", url: "" });
                  setAddError(null);
                }}
              >
                {t("clash.prompts.cancel")}
              </Button>
              <Button type="submit" disabled={busy === "add"}>
                {busy === "add" && <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />}
                {t("clash.subs.add")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleteBusy) {
            setPendingDelete(null);
            setDeleteError(null);
          }
        }}
      >
        <AlertDialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = deleteTriggerRef.current;
            deleteTriggerRef.current = null;
            if (trigger?.isConnected) trigger.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("clash.actions.delete")}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              {t("clash.subs.confirmDelete", { name: pendingDelete?.name ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && (
            <p role="alert" className="text-foreground flex items-start gap-1.5 text-sm">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0 break-words">{deleteError}</span>
            </p>
          )}
          <AlertDialogFooter>
            <Button
              type="button"
              variant="outline"
              autoFocus
              disabled={deleteBusy}
              onClick={() => {
                setPendingDelete(null);
                setDeleteError(null);
              }}
            >
              {t("clash.prompts.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleteBusy}
              onClick={() => void remove()}
            >
              {deleteBusy && <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />}
              {t("clash.prompts.delete")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** `Subscriptions 3` — how many entries the section below holds. */
function GroupHeader({ label, count }: { label: string; count: number | null }) {
  return (
    <div className="text-muted-foreground flex items-center gap-1.5 px-0.5 text-xs font-medium">
      <span>{label}</span>
      <span className="font-mono text-[11px] tabular-nums">{count === null ? "—" : count}</span>
    </div>
  );
}

function InlineEmpty({ text }: { text: string }) {
  return (
    <div className="text-muted-foreground rounded-lg border border-dashed px-3.5 py-2.5 text-xs">
      {text}
    </div>
  );
}

function SubscriptionCard({
  item,
  active,
  busy,
  activating,
  disabled,
  onUpdate,
  onActivate,
  onDelete,
}: {
  item: ClashSubscription;
  active: boolean;
  busy: boolean;
  activating: boolean;
  disabled: boolean;
  onUpdate: () => void;
  onActivate: () => void;
  onDelete: () => void;
}) {
  const { t, language } = useAppTranslation();
  const used = item.upload + item.download;
  const percent =
    item.total > 0 ? Math.min(100, Math.max(1, Math.round((used / item.total) * 100))) : 0;
  const locale = language?.startsWith("zh") ? "zh-CN" : "en";
  const canActivate = !active && !disabled;

  return (
    <div
      className={cn(
        "rounded-lg border transition-colors",
        active ? "border-primary/50 bg-primary/5" : "bg-card/40"
      )}
    >
      <div className="flex items-start gap-1">
        <button
          type="button"
          aria-pressed={active}
          aria-busy={activating || busy}
          disabled={!canActivate}
          onClick={onActivate}
          aria-label={t("clash.subs.use", { name: item.name })}
          className={cn(
            "focus-visible:outline-foreground text-foreground flex min-w-0 flex-1 flex-col gap-2 rounded-lg p-3.5 text-left outline-none focus-visible:outline-2 focus-visible:-outline-offset-2",
            canActivate ? "hover:bg-accent/40 cursor-pointer" : "cursor-default"
          )}
        >
          <span className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-sm font-medium" title={item.name}>
              {item.name}
            </span>
            <span
              className="bg-secondary text-secondary-foreground shrink-0 rounded px-1 font-mono text-[11px] leading-4"
              title={t("clash.subs.clashConfig")}
            >
              C
            </span>
            {activating && (
              <Loader2 aria-hidden="true" className="text-primary size-3.5 shrink-0 animate-spin" />
            )}
            {!activating && active && (
              <Check aria-hidden="true" className="text-primary size-3.5 shrink-0" />
            )}
            {item.error && (
              <Badge variant="destructive" className="shrink-0">
                {t("clash.subs.failed")}
              </Badge>
            )}
          </span>

          <span className="text-muted-foreground flex items-baseline gap-2 text-xs">
            <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={item.url}>
              {hostOf(item.url)}
            </span>
            {item.lastUpdated && (
              <span className="shrink-0">
                {elapsed(item.lastUpdated, locale, t("clash.subs.justNow"))}
              </span>
            )}
          </span>

          {(item.total > 0 || item.expire) && (
            <span className="flex items-baseline gap-2 text-xs">
              {item.total > 0 && (
                <span className="text-muted-foreground font-mono tabular-nums">
                  {formatBytes(used)} / {formatBytes(item.total)}
                </span>
              )}
              {item.expire && (
                <span className="text-muted-foreground ml-auto shrink-0 text-[11px] tabular-nums">
                  {date(item.expire)}
                </span>
              )}
            </span>
          )}

          {item.total > 0 && (
            <span className="bg-muted block h-1 w-full overflow-hidden rounded-full">
              <span
                className={cn(
                  "block h-full rounded-full",
                  percent >= 90 ? "bg-red-500" : percent >= 70 ? "bg-amber-500" : "bg-primary"
                )}
                style={{ width: `${percent}%` }}
              />
            </span>
          )}
        </button>
        <div className="flex shrink-0 items-center gap-1 p-1.5">
          <IconButton
            title={t("clash.subs.updateNamed", { name: item.name })}
            onClick={onUpdate}
            disabled={disabled}
          >
            {busy ? (
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw aria-hidden="true" className="size-3.5" />
            )}
          </IconButton>
          <IconButton
            title={t("clash.subs.deleteNamed", { name: item.name })}
            onClick={onDelete}
            disabled={disabled}
          >
            <Trash2 aria-hidden="true" className="size-3.5" />
          </IconButton>
        </div>
      </div>
      {item.error && (
        <div className="px-3.5 pb-3">
          <ErrorNote message={item.error} />
        </div>
      )}
    </div>
  );
}

function LocalCard({
  profile,
  active,
  activating,
  disabled,
  onActivate,
}: {
  profile: ClashProfile;
  active: boolean;
  activating: boolean;
  disabled: boolean;
  onActivate: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-busy={activating}
      disabled={active || disabled}
      onClick={onActivate}
      className={cn(
        "focus-visible:outline-foreground text-foreground flex w-full items-center gap-2 rounded-lg border px-3.5 py-2.5 text-left text-sm transition-colors outline-none focus-visible:outline-2 focus-visible:-outline-offset-2",
        active ? "border-primary/50 bg-primary/5" : "bg-card/40",
        !active && !disabled ? "hover:bg-accent/40 cursor-pointer" : "cursor-default"
      )}
    >
      <span className="min-w-0 flex-1 truncate font-medium" title={profile.id}>
        {profile.name}
      </span>
      {activating && (
        <Loader2 aria-hidden="true" className="text-primary size-3.5 shrink-0 animate-spin" />
      )}
      {!activating && active && (
        <Check aria-hidden="true" className="text-primary size-3.5 shrink-0" />
      )}
      <span className="text-muted-foreground shrink-0 font-mono text-[11px] tabular-nums">
        {formatBytes(profile.size)}
      </span>
    </button>
  );
}
