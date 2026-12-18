import { useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  AppWindow,
  Pencil,
  Play,
  Plus,
  Search,
  SearchX,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import type { AppView, LocalApp } from "@/commands";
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
import { browserErrorKeyOf } from "@/hooks/use-browser-credentials";
import { useBrowserApps } from "@/hooks/use-browser-apps";

function splitPath(path: string): { dir: string; name: string } {
  const index = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  if (index < 0) return { dir: "", name: path };
  return { dir: path.slice(0, index + 1), name: path.slice(index + 1) };
}

/**
 * The local-app view: a grid of `.exe` / `.lnk` shortcuts.
 *
 * The view loads its own data. Entries whose path no longer exists stay in the
 * list and are not launchable, but still editable and removable — the drive
 * may only be unplugged for now.
 */
export default function AppsView() {
  const { t } = useAppTranslation();
  const { apps, loading, missing, error, refresh, save, remove, launch } = useBrowserApps();
  const searchRef = useRef<HTMLInputElement>(null);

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
      toast.error(t(browserErrorKeyOf(failure)));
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
      toast.error(t(browserErrorKeyOf(failure)));
    } finally {
      setDeleting(false);
      setPendingDelete(null);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search
            aria-hidden
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
          />
          <Input
            ref={searchRef}
            value={query}
            className="pl-8"
            placeholder={t("browser.apps.search")}
            aria-label={t("browser.apps.search")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <Button size="sm" onClick={openCreate}>
          <Plus className="size-3.5" aria-hidden />
          {t("browser.apps.add")}
        </Button>
      </div>

      {missing > 0 && (
        <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
          {t("browser.apps.missingSummary", { count: missing })}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading && apps.length === 0 ? (
          <div role="status" className="flex flex-col gap-2">
            <p className="text-muted-foreground text-xs">{t("browser.apps.loading")}</p>
            <div
              aria-hidden="true"
              className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3"
            >
              {Array.from({ length: 6 }, (_, index) => (
                <Skeleton key={index} className="h-28 w-full" />
              ))}
            </div>
          </div>
        ) : error && apps.length === 0 ? (
          <div
            role="alert"
            className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center"
          >
            <AlertCircle aria-hidden className="text-foreground size-6" />
            <p className="text-foreground max-w-72 text-xs break-words">{error}</p>
            <Button variant="outline" size="sm" disabled={loading} onClick={() => void refresh()}>
              {t("browser.common.retry")}
            </Button>
          </div>
        ) : apps.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <AppWindow aria-hidden className="text-muted-foreground size-8" />
            <p className="text-muted-foreground text-sm">{t("browser.apps.empty")}</p>
            <Button size="sm" onClick={openCreate}>
              <Plus className="size-3.5" aria-hidden />
              {t("browser.apps.add")}
            </Button>
          </div>
        ) : (
          <div className="flex h-full min-h-0 flex-col gap-2">
            {error && (
              <div
                role="alert"
                className="text-foreground flex items-start gap-2 rounded-lg border px-2.5 py-2 text-xs"
              >
                <AlertCircle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 break-words">{error}</span>
                <Button
                  variant="outline"
                  size="xs"
                  className="shrink-0"
                  disabled={loading}
                  onClick={() => void refresh()}
                >
                  {t("browser.common.retry")}
                </Button>
              </div>
            )}
            {loading && (
              <p role="status" className="text-muted-foreground text-xs">
                {t("browser.common.loading")}
              </p>
            )}
            {filtered.length === 0 ? (
              <div
                role="status"
                className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-10 text-center"
              >
                <SearchX aria-hidden className="text-muted-foreground size-6" />
                <p className="text-muted-foreground text-sm">{t("browser.apps.noResults")}</p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setQuery("");
                    searchRef.current?.focus();
                  }}
                >
                  {t("browser.apps.clearSearch")}
                </Button>
              </div>
            ) : (
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3">
                {filtered.map((view) => {
                  const { dir, name } = splitPath(view.app.path);
                  return (
                    <li
                      key={view.app.id}
                      className="bg-card flex flex-col gap-2 rounded-md border p-3"
                    >
                      <div className="flex items-start gap-2">
                        <div className="bg-muted flex size-9 shrink-0 items-center justify-center rounded">
                          <AppWindow aria-hidden className="text-muted-foreground size-4" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium" title={view.app.label}>
                            {view.app.label}
                          </p>
                          <p
                            className="text-muted-foreground flex min-w-0 text-xs"
                            title={view.app.path}
                          >
                            {dir && <span className="min-w-0 flex-1 truncate">{dir}</span>}
                            <span className="max-w-[70%] min-w-0 shrink-0 truncate">{name}</span>
                          </p>
                        </div>
                      </div>

                      <div className="flex min-h-5 items-center gap-2">
                        {!view.available && (
                          <Badge variant="outline" className="text-[10px]">
                            {t("browser.apps.missingBadge")}
                          </Badge>
                        )}
                      </div>

                      <div className="mt-auto flex items-center gap-1">
                        <Button
                          size="sm"
                          disabled={!view.available}
                          onClick={() => void handleLaunch(view)}
                        >
                          <Play className="size-3.5" aria-hidden />
                          {t("browser.apps.launch")}
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t("browser.apps.edit")}
                          title={t("browser.apps.edit")}
                          onClick={() => openEdit(view.app)}
                        >
                          <Pencil className="size-3.5" aria-hidden />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t("browser.apps.delete")}
                          title={t("browser.apps.delete")}
                          onClick={() => setPendingDelete(view)}
                        >
                          <Trash2 className="size-3.5" aria-hidden />
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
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
