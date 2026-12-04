// The project tab: the machine-local project registry used by project-scoped
// installs. It only maintains and displays `{ id, name, root }`; project-level
// scanning and branches are a later phase.

import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
  agentSyncErrorKey,
  agentSyncProjectRemove,
  agentSyncProjectSave,
  isAgentSyncError,
  type AgentSyncActionError,
  type ProjectRecord,
} from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncStatus } from "@/hooks/use-agent-sync-status";

type Draft = {
  id: string;
  name: string;
  root: string;
  /** True while editing an existing id, which is immutable. */
  editing: boolean;
};

const EMPTY_DRAFT: Draft = { id: "", name: "", root: "", editing: false };

export function ProjectTab() {
  const { t } = useAppTranslation();
  const status = useAgentSyncStatus();
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AgentSyncActionError | null>(null);

  const projects = status.data?.global.projects ?? [];

  const reportError = (cause: unknown) => {
    console.error("Agent-sync project action failed:", cause);
    const code = isAgentSyncError(cause) ? cause.code : "unknown";
    setError(code);
    toast.error(t(agentSyncErrorKey(code)));
  };

  const save = async () => {
    if (draft.id.trim() === "" || draft.root.trim() === "") return;
    setBusy(true);
    setError(null);

    try {
      const record: ProjectRecord = {
        id: draft.id.trim(),
        name: draft.name.trim() || draft.id.trim(),
        root: draft.root.trim(),
        updatedAt: 0,
      };
      await agentSyncProjectSave(record);
      setDraft(EMPTY_DRAFT);
      status.refresh();
    } catch (cause: unknown) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (project: ProjectRecord) => {
    setBusy(true);
    setError(null);

    try {
      await agentSyncProjectRemove(project.id);
      status.refresh();
    } catch (cause: unknown) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (project: ProjectRecord) => {
    setDraft({
      id: project.id,
      name: project.name,
      root: project.root,
      editing: true,
    });
  };

  return (
    <section className="border-border bg-card shadow-soft space-y-4 rounded-lg border p-4">
      <header className="space-y-1">
        <h2 className="text-sm font-medium">{t("agent-sync.project.title")}</h2>
        <p className="text-muted-foreground text-sm">{t("agent-sync.project.description")}</p>
      </header>

      {error !== null && <p className="text-destructive text-xs">{t(agentSyncErrorKey(error))}</p>}

      {projects.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("agent-sync.project.empty")}</p>
      ) : (
        <ul className="space-y-1.5">
          {projects.map((project) => (
            <li
              key={project.id}
              className="border-border flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-xs"
            >
              <Badge variant="outline" className="font-mono">
                {project.id}
              </Badge>
              <span className="font-medium break-words">{project.name || project.id}</span>
              <span className="text-muted-foreground font-mono break-all">{project.root}</span>
              <span className="ml-auto flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => startEdit(project)}
                  disabled={busy}
                  title={t("agent-sync.project.edit")}
                >
                  <Pencil />
                  {t("agent-sync.project.edit")}
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => void remove(project)}
                  disabled={busy}
                  title={t("agent-sync.project.remove")}
                >
                  <Trash2 />
                  {t("agent-sync.project.remove")}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}

      <div className="border-border space-y-2 border-t pt-4">
        <h3 className="text-sm font-medium">
          {draft.editing ? t("agent-sync.project.editTitle") : t("agent-sync.project.addTitle")}
        </h3>
        <div className="grid gap-2 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="agent-sync-project-id">{t("agent-sync.project.id")}</Label>
            <Input
              id="agent-sync-project-id"
              value={draft.id}
              placeholder="wingharness-argus"
              disabled={busy || draft.editing}
              onChange={(event) => setDraft({ ...draft, id: event.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-sync-project-name">{t("agent-sync.project.name")}</Label>
            <Input
              id="agent-sync-project-name"
              value={draft.name}
              placeholder={draft.id || "WingHarness Argus"}
              disabled={busy}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-sync-project-root">{t("agent-sync.project.root")}</Label>
            <Input
              id="agent-sync-project-root"
              value={draft.root}
              placeholder="D:/WingHarness-argus"
              disabled={busy}
              onChange={(event) => setDraft({ ...draft, root: event.target.value })}
            />
          </div>
        </div>
        <p className="text-muted-foreground text-xs">{t("agent-sync.project.idHint")}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            onClick={() => void save()}
            disabled={busy || draft.id.trim() === "" || draft.root.trim() === ""}
          >
            {draft.editing ? <Pencil /> : <Plus />}
            {draft.editing ? t("agent-sync.project.save") : t("agent-sync.project.add")}
          </Button>
          {draft.editing && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setDraft(EMPTY_DRAFT)}
              disabled={busy}
            >
              {t("agent-sync.common.cancel")}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
