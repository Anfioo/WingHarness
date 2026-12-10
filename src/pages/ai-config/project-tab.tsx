// The project tab: the machine-local project registry used by project-scoped
// installs. Adding and editing happen in a dialog; the list is the page.

import { FolderGit2, FolderOpen, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
  agentSyncErrorKey,
  agentSyncProjectBind,
  agentSyncProjectRemove,
  agentSyncProjectSave,
  isAgentSyncError,
  type AgentSyncActionError,
  type ProjectRecord,
} from "@/commands";
import { PathText } from "@/components/agent-sync/display";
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
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncPage } from "./context";

type ProjectDraft = {
  id: string;
  name: string;
  root: string;
  /** True while editing an existing id, which is immutable. */
  editing: boolean;
};

const EMPTY_DRAFT: ProjectDraft = { id: "", name: "", root: "", editing: false };

export function ProjectTab() {
  const { t } = useAppTranslation();
  const { status } = useAgentSyncPage();

  const [draft, setDraft] = useState<ProjectDraft>(EMPTY_DRAFT);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AgentSyncActionError | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<ProjectRecord | null>(null);
  const [removing, setRemoving] = useState(false);
  const [bindTarget, setBindTarget] = useState<ProjectRecord | null>(null);
  const [bindRoot, setBindRoot] = useState("");
  const [binding, setBinding] = useState(false);

  const projects = status.data?.global.projects ?? [];

  const reportError = (cause: unknown) => {
    console.error("Agent-sync project action failed:", cause);
    const code = isAgentSyncError(cause) ? cause.code : "unknown";
    setError(code);
    setErrorDetail(isAgentSyncError(cause) ? cause.message : null);
    toast.error(t(agentSyncErrorKey(code)));
  };

  const derivedId = draft.root
    .trim()
    .split(/[\\/]/)
    .filter(Boolean)
    .pop()
    ?.toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  const openAdd = () => {
    setDraft(EMPTY_DRAFT);
    setError(null);
    setErrorDetail(null);
    setDialogOpen(true);
  };

  const openEdit = (project: ProjectRecord) => {
    setDraft({
      id: project.id,
      name: project.name,
      root: project.root,
      editing: true,
    });
    setError(null);
    setErrorDetail(null);
    setDialogOpen(true);
  };

  const openBind = (project: ProjectRecord) => {
    setBindTarget(project);
    setBindRoot(project.root);
    setError(null);
    setErrorDetail(null);
  };

  const bind = async () => {
    const project = bindTarget;
    if (project === null || bindRoot.trim() === "") return;

    setBinding(true);
    setError(null);
    setErrorDetail(null);

    try {
      await agentSyncProjectBind(project.id, bindRoot.trim());
      setBindTarget(null);
      setBindRoot("");
      status.refresh();
    } catch (cause: unknown) {
      reportError(cause);
    } finally {
      setBinding(false);
    }
  };

  const save = async () => {
    if (draft.root.trim() === "") return;
    setBusy(true);
    setError(null);
    setErrorDetail(null);

    try {
      const record: ProjectRecord = {
        // Empty is fine: the backend derives the slug from the root folder.
        id: draft.id.trim(),
        name: draft.name.trim(),
        root: draft.root.trim(),
        // The backend fills the branch and worktree path once the project
        // store is created by the first project install.
        branch: "",
        worktreePath: "",
        updatedAt: 0,
      };
      await agentSyncProjectSave(record);
      setDialogOpen(false);
      setDraft(EMPTY_DRAFT);
      status.refresh();
    } catch (cause: unknown) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const project = removeTarget;
    if (project === null) return;

    setRemoving(true);
    setError(null);

    try {
      await agentSyncProjectRemove(project.id);
      setRemoveTarget(null);
      status.refresh();
    } catch (cause: unknown) {
      reportError(cause);
    } finally {
      setRemoving(false);
    }
  };

  const renderContent = () => {
    if (status.loading && status.data === null) {
      return <p className="text-muted-foreground text-sm">{t("agent-sync.loading")}</p>;
    }

    if (projects.length === 0) {
      return (
        <section className="border-border bg-card shadow-soft flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-12 text-center">
          <span className="bg-muted text-muted-foreground flex size-11 items-center justify-center rounded-full">
            <FolderGit2 className="size-5" />
          </span>
          <p className="text-muted-foreground text-sm">{t("agent-sync.project.empty")}</p>
          <Button size="sm" onClick={openAdd}>
            <Plus />
            {t("agent-sync.project.add")}
          </Button>
        </section>
      );
    }

    return (
      <section className="bg-card shadow-soft overflow-hidden rounded-lg border">
        <ul className="divide-border divide-y">
          {projects.map((project) => {
            const unbound = project.root.trim() === "";
            return (
              <li key={project.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                <span className="bg-muted text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-md">
                  <FolderGit2 className="size-4" />
                </span>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium break-words">
                      {project.name || project.id}
                    </span>
                    <span className="border-border text-muted-foreground rounded border px-1 py-0.5 font-mono text-[11px]">
                      {project.id}
                    </span>
                    {unbound && (
                      <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1 py-0.5 text-[11px] text-amber-700 dark:text-amber-400">
                        {t("agent-sync.project.unbound")}
                      </span>
                    )}
                  </div>
                  {unbound ? (
                    <p className="text-muted-foreground text-xs">
                      {t("agent-sync.project.unboundHint")}
                    </p>
                  ) : (
                    <PathText path={project.root} maxLength={88} copyable />
                  )}
                  {project.worktreePath !== "" && (
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="text-muted-foreground shrink-0 text-[11px]">
                        {t("agent-sync.project.store")}
                      </span>
                      <PathText path={project.worktreePath} maxLength={88} copyable />
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {unbound ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => openBind(project)}
                      disabled={busy}
                    >
                      <FolderOpen />
                      {t("agent-sync.project.bind")}
                    </Button>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => openEdit(project)}
                      disabled={busy}
                    >
                      <Pencil />
                      {t("agent-sync.project.edit")}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    onClick={() => setRemoveTarget(project)}
                    disabled={busy}
                  >
                    <Trash2 />
                    {t("agent-sync.project.remove")}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    );
  };

  return (
    <div className="space-y-3">
      <section className="bg-card shadow-soft flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3">
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-sm font-semibold">{t("agent-sync.project.title")}</h2>
          <p className="text-muted-foreground text-xs">{t("agent-sync.project.description")}</p>
        </div>
        <Button size="sm" onClick={openAdd}>
          <Plus />
          {t("agent-sync.project.add")}
        </Button>
      </section>

      {error !== null && (
        <p className="text-destructive text-xs">
          {t(agentSyncErrorKey(error))}
          {errorDetail && <span className="text-muted-foreground"> — {errorDetail}</span>}
        </p>
      )}
      {status.error !== null && (
        <p className="text-destructive text-xs">{t(agentSyncErrorKey(status.error))}</p>
      )}

      {renderContent()}

      <Dialog open={dialogOpen} onOpenChange={(open) => !busy && setDialogOpen(open)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {draft.editing ? t("agent-sync.project.editTitle") : t("agent-sync.project.addTitle")}
            </DialogTitle>
            <DialogDescription>{t("agent-sync.project.idHint")}</DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="agent-sync-project-root">{t("agent-sync.project.root")}</Label>
              <Input
                id="agent-sync-project-root"
                value={draft.root}
                placeholder="D:/WingHarness"
                autoFocus
                disabled={busy}
                onChange={(event) => setDraft({ ...draft, root: event.target.value })}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="agent-sync-project-id">{t("agent-sync.project.id")}</Label>
                <Input
                  id="agent-sync-project-id"
                  value={draft.id}
                  placeholder={derivedId || "demo"}
                  disabled={busy || draft.editing}
                  onChange={(event) => setDraft({ ...draft, id: event.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="agent-sync-project-name">{t("agent-sync.project.name")}</Label>
                <Input
                  id="agent-sync-project-name"
                  value={draft.name}
                  placeholder={draft.id || derivedId || "Demo"}
                  disabled={busy}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
              </div>
            </div>

            {error !== null && (
              <p className="text-destructive text-xs">{t(agentSyncErrorKey(error))}</p>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={busy}>
              {t("agent-sync.common.cancel")}
            </Button>
            <Button onClick={() => void save()} disabled={busy || draft.root.trim() === ""}>
              {draft.editing ? <Pencil /> : <Plus />}
              {draft.editing ? t("agent-sync.project.save") : t("agent-sync.project.add")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={bindTarget !== null}
        onOpenChange={(open) => {
          if (!open && !binding) setBindTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("agent-sync.project.bindTitle")}</DialogTitle>
            <DialogDescription>{t("agent-sync.project.bindHint")}</DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <Label htmlFor="agent-sync-project-bind-root">{t("agent-sync.project.root")}</Label>
            <Input
              id="agent-sync-project-bind-root"
              value={bindRoot}
              placeholder="D:/WingHarness"
              autoFocus
              disabled={binding}
              onChange={(event) => setBindRoot(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !binding && bindRoot.trim() !== "") {
                  event.preventDefault();
                  void bind();
                }
              }}
            />
            <p className="text-muted-foreground text-xs">
              {t("agent-sync.project.bindStoreHint", { id: bindTarget?.id ?? "" })}
            </p>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setBindTarget(null)} disabled={binding}>
              {t("agent-sync.common.cancel")}
            </Button>
            <Button onClick={() => void bind()} disabled={binding || bindRoot.trim() === ""}>
              <FolderOpen />
              {binding ? t("agent-sync.project.binding") : t("agent-sync.project.bind")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={removeTarget !== null}
        onOpenChange={(open) => {
          if (!open && !removing) setRemoveTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("agent-sync.project.removeConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("agent-sync.project.removeConfirmDescription", {
                name: removeTarget?.name || removeTarget?.id || "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removing}>
              {t("agent-sync.common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={removing}
              onClick={(event) => {
                event.preventDefault();
                void remove();
              }}
            >
              {removing ? t("agent-sync.project.removing") : t("agent-sync.project.remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
