import { useMemo, useState } from "react";
import { AlertTriangle, AppWindow, Pencil, Play, Plus, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { browser as browserCommands, type AppView, type LocalApp } from "@/commands";
import { AppDialog } from "@/components/browser/app-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useBrowserApps } from "@/hooks/use-browser-apps";
import { cn } from "@/lib/utils";

/** The i18n key a failed command is shown as, never the raw error. */
function failureKey(error: unknown): string {
  const code = browserCommands.isBrowserError(error) ? error.code : "internal";
  return browserCommands.browserErrorKey(code);
}

/**
 * The local-app view: a grid of `.exe` / `.lnk` shortcuts.
 *
 * The view loads its own data. Entries whose path no longer exists stay in the
 * list, greyed out and not launchable, but still editable and removable — the
 * drive may only be unplugged for now.
 */
export default function AppsView() {
  const { t } = useAppTranslation();
  const { apps, loading, missing, error, save, remove, launch } = useBrowserApps();

  const [query, setQuery] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<LocalApp | null>(null);
  const [pendingDelete, setPendingDelete] = useState<AppView | null>(null);
  const [deleting, setDeleting] = useState(false);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return apps;
    return apps.filter(
      ({ app }) =>
        app.label.toLowerCase().includes(needle) || app.path.toLowerCase().includes(needle)
    );
  }, [apps, query]);

  const handleLaunch = async (target: AppView) => {
    try {
      await launch(target.app.id);
      // No success toast: the app is an external process the user can see.
    } catch (failure) {
      console.error("Failed to start a local app:", failure);
      toast.error(t(failureKey(failure)));
    }
  };

  const openCreate = () => {
    setEditing(null);
    setDialogOpen(true);
  };

  const openEdit = (app: LocalApp) => {
    setEditing(app);
    setDialogOpen(true);
  };

  const changeDialog = (next: boolean) => {
    setDialogOpen(next);
    if (!next) setEditing(null);
  };

  const confirmDelete = async () => {
    if (!pendingDelete || deleting) return;

    setDeleting(true);
    try {
      await remove(pendingDelete.app.id);
    } catch (failure) {
      console.error("Failed to remove a local app:", failure);
      toast.error(t(failureKey(failure)));
    } finally {
      setDeleting(false);
      setPendingDelete(null);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Input
            value={query}
            className="pl-8"
            placeholder={t("browser.apps.search")}
            aria-label={t("browser.apps.search")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <Button size="sm" onClick={openCreate}>
          <Plus className="size-3.5" />
          {t("browser.apps.add")}
        </Button>
      </div>

      {missing > 0 && (
        <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
          <AlertTriangle className="size-3.5" />
          {t("browser.apps.missing")}
        </p>
      )}

      {error && <p className="text-destructive text-xs">{error}</p>}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <div
            className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3"
            aria-busy="true"
          >
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} className="h-28 w-full" />
            ))}
          </div>
        ) : apps.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <AppWindow className="text-muted-foreground size-8" />
            <p className="text-muted-foreground text-sm">{t("browser.apps.empty")}</p>
            <Button size="sm" onClick={openCreate}>
              <Plus className="size-3.5" />
              {t("browser.apps.add")}
            </Button>
          </div>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3">
            {filtered.map((view) => (
              <li
                key={view.app.id}
                className={cn(
                  "bg-card flex flex-col gap-3 rounded-md border p-3",
                  !view.available && "opacity-60"
                )}
              >
                <div className="flex items-start gap-2">
                  <div className="bg-muted flex size-9 shrink-0 items-center justify-center rounded">
                    <AppWindow className="text-muted-foreground size-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{view.app.label}</p>
                    <p className="text-muted-foreground truncate text-xs" title={view.app.path}>
                      {view.app.path}
                    </p>
                  </div>
                  {!view.available && (
                    <Badge variant="outline" title={t("browser.apps.missing")}>
                      {t("browser.apps.missing")}
                    </Badge>
                  )}
                </div>

                <div className="flex items-center gap-1">
                  <Button
                    size="sm"
                    disabled={!view.available}
                    onClick={() => void handleLaunch(view)}
                  >
                    <Play className="size-3.5" />
                    {t("browser.apps.launch")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("browser.apps.edit")}
                    title={t("browser.apps.edit")}
                    onClick={() => openEdit(view.app)}
                  >
                    <Pencil className="size-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("browser.apps.delete")}
                    title={t("browser.apps.delete")}
                    onClick={() => setPendingDelete(view)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <AppDialog open={dialogOpen} app={editing} onOpenChange={changeDialog} onSave={save} />

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(next) => !next && !deleting && setPendingDelete(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("browser.apps.delete")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("browser.apps.deleteConfirm", { label: pendingDelete?.app.label ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>
              {t("browser.bookmark.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              onClick={(event) => {
                event.preventDefault();
                void confirmDelete();
              }}
            >
              {t("browser.apps.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
