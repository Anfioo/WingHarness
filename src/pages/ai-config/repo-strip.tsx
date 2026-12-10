// The repository strip: one compact row for the repository state and the
// pull/push actions. Initialization is the only state that expands into a
// form; everything else stays out of the asset workspace's way.

import {
  AlertTriangle,
  CloudDownload,
  CloudUpload,
  Clock3,
  FolderGit2,
  GitBranch,
  GitFork,
  RefreshCw,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
  agentSyncErrorKey,
  agentSyncInit,
  agentSyncPull,
  agentSyncPush,
  isAgentSyncError,
  type InitOutcome,
  type SyncOutcome,
} from "@/commands";
import { ToneBadge, baseName, KindIcon } from "@/components/agent-sync/display";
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncPage } from "./context";

const PULL_CHANGE_KEYS: Record<string, string> = {
  updated: "agent-sync.pull.change.updated",
  deleted: "agent-sync.pull.change.deleted",
};

export function RepoStrip() {
  const { t } = useAppTranslation();
  const { status, activity, refreshAll } = useAgentSyncPage();

  const [initRemote, setInitRemote] = useState("");
  const [initializing, setInitializing] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pullOutcome, setPullOutcome] = useState<SyncOutcome | null>(null);
  const [pullOpen, setPullOpen] = useState(false);
  const [initOutcome, setInitOutcome] = useState<InitOutcome | null>(null);

  const repo = status.data?.repo ?? null;
  const busy = initializing || pulling || pushBusy;

  const showError = (cause: unknown) => {
    console.error("Agent-sync repository action failed:", cause);
    toast.error(t(agentSyncErrorKey(isAgentSyncError(cause) ? cause.code : "unknown")));
  };

  const handleInit = async () => {
    setInitializing(true);

    try {
      const outcome = await agentSyncInit(initRemote.trim() === "" ? null : initRemote.trim());
      setInitRemote("");
      setInitOutcome(outcome);
      refreshAll();
      toast.success(t("agent-sync.repo.initialized"));
    } catch (cause: unknown) {
      showError(cause);
    } finally {
      setInitializing(false);
    }
  };

  const handlePull = async () => {
    setPulling(true);

    try {
      const outcome = await agentSyncPull();
      refreshAll();

      if (outcome.needsConfirm) {
        setPullOutcome(outcome);
        setPullOpen(true);
      } else if (outcome.pulled) {
        toast.success(t("agent-sync.pull.done"));
      } else {
        toast.info(t("agent-sync.pull.none"));
      }
    } catch (cause: unknown) {
      showError(cause);
    } finally {
      setPulling(false);
    }
  };

  const handlePush = async () => {
    setPushBusy(true);

    try {
      const outcome = await agentSyncPush();
      refreshAll();

      if (outcome.pushed) {
        toast.success(t("agent-sync.repo.pushDone"));
      } else {
        toast.info(t("agent-sync.repo.pushNothing"));
      }
    } catch (cause: unknown) {
      showError(cause);
    } finally {
      setPushBusy(false);
    }
  };

  if (status.loading && repo === null) {
    return (
      <section className="bg-card shadow-soft flex shrink-0 items-center gap-3 rounded-lg border px-4 py-3">
        <Skeleton className="size-9 rounded-md" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-3.5 w-40" />
          <Skeleton className="h-3 w-72" />
        </div>
      </section>
    );
  }

  if (status.error === "repo-schema-unsupported") {
    return (
      <section className="border-destructive/40 bg-destructive/5 shrink-0 rounded-lg border px-4 py-3">
        <div className="flex items-start gap-2">
          <AlertTriangle className="text-destructive mt-0.5 size-4 shrink-0" />
          <div className="space-y-1">
            <h2 className="text-destructive text-sm font-medium">{t("agent-sync.repo.blocked")}</h2>
            <p className="text-muted-foreground text-sm">{t("agent-sync.repo.blockedHint")}</p>
            <p className="text-muted-foreground text-xs">
              {t(agentSyncErrorKey("repo-schema-unsupported"))}
            </p>
          </div>
        </div>
      </section>
    );
  }

  const uninitialized =
    status.error === "repo-not-initialized" || (repo !== null && !repo.initialized);

  if (uninitialized) {
    return (
      <section className="border-border bg-card shadow-soft flex shrink-0 flex-col items-center gap-4 rounded-lg border border-dashed px-6 py-8 text-center">
        <span className="bg-muted text-muted-foreground flex size-11 items-center justify-center rounded-full">
          <FolderGit2 className="size-5" />
        </span>
        <div className="max-w-md space-y-1">
          <h2 className="text-sm font-semibold">{t("agent-sync.repo.uninitialized")}</h2>
          <p className="text-muted-foreground text-sm">{t("agent-sync.repo.uninitializedHint")}</p>
        </div>
        <div className="flex w-full max-w-xl flex-col items-stretch gap-2 sm:flex-row">
          <div className="min-w-0 flex-1 space-y-1.5 text-left">
            <Label htmlFor="agent-sync-init-remote">{t("agent-sync.repo.remote")}</Label>
            <Input
              id="agent-sync-init-remote"
              value={initRemote}
              placeholder={t("agent-sync.repo.remotePlaceholder")}
              onChange={(event) => setInitRemote(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !initializing) {
                  event.preventDefault();
                  void handleInit();
                }
              }}
              disabled={initializing}
            />
          </div>
          <Button className="self-end" onClick={() => void handleInit()} disabled={initializing}>
            {initializing ? t("agent-sync.repo.initializing") : t("agent-sync.repo.initialize")}
          </Button>
        </div>
      </section>
    );
  }

  if (status.error !== null) {
    return (
      <section className="border-destructive/40 bg-destructive/5 shrink-0 rounded-lg border px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <AlertTriangle className="text-destructive size-4 shrink-0" />
          <span className="text-destructive min-w-0 flex-1 text-sm">
            {t(agentSyncErrorKey(status.error))}
          </span>
          <Button variant="outline" size="sm" onClick={refreshAll} disabled={status.loading}>
            <RefreshCw className={status.loading ? "animate-spin" : undefined} />
            {t("agent-sync.common.retry")}
          </Button>
        </div>
      </section>
    );
  }

  if (repo === null) {
    return (
      <section className="bg-card shadow-soft flex shrink-0 items-center gap-3 rounded-lg border px-4 py-3">
        <Skeleton className="size-9 rounded-md" />
        <Skeleton className="h-3.5 w-48" />
      </section>
    );
  }

  return (
    <>
      <section className="bg-card shadow-soft flex shrink-0 flex-wrap items-center gap-x-5 gap-y-3 rounded-lg border px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="bg-muted text-muted-foreground flex size-9 shrink-0 items-center justify-center rounded-md">
            <FolderGit2 className="size-4" />
          </span>
          <div className="min-w-0 space-y-0.5">
            <div className="flex min-w-0 items-center gap-2">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="max-w-56 cursor-default truncate text-sm font-semibold">
                    {baseName(repo.path)}
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="font-mono">
                  {repo.path}
                </TooltipContent>
              </Tooltip>
              <ToneBadge tone={repo.clean ? "emerald" : "amber"}>
                {repo.clean ? t("agent-sync.repo.clean") : t("agent-sync.repo.dirty")}
              </ToneBadge>
            </div>
            <div className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
              <GitBranch className="size-3.5 shrink-0" />
              <span className="max-w-40 truncate">{repo.branch}</span>
              {repo.head && (
                <>
                  <span aria-hidden>·</span>
                  <span className="font-mono">{repo.head.slice(0, 7)}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs">
          <GitFork className="text-muted-foreground size-3.5 shrink-0" />
          <span
            className="text-muted-foreground truncate"
            title={repo.remote ?? t("agent-sync.repo.none")}
          >
            {repo.remote ?? t("agent-sync.repo.none")}
          </span>
        </div>

        {activity && (
          <div className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
            <Clock3 className="size-3.5 shrink-0" />
            <span className="truncate">{activity}</span>
          </div>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void handlePull()} disabled={busy}>
            <CloudDownload className={pulling ? "animate-pulse" : undefined} />
            {pulling ? t("agent-sync.repo.pulling") : t("agent-sync.repo.pull")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => void handlePush()} disabled={busy}>
            <CloudUpload className={pushBusy ? "animate-pulse" : undefined} />
            {pushBusy ? t("agent-sync.repo.pushing") : t("agent-sync.repo.push")}
          </Button>
        </div>
      </section>

      {initOutcome !== null && initOutcome.projects.length > 0 && (
        <section className="bg-card shadow-soft shrink-0 space-y-2 rounded-lg border px-4 py-3">
          <div className="min-w-0 space-y-0.5">
            <h2 className="text-sm font-semibold">{t("agent-sync.repo.adoptedTitle")}</h2>
            <p className="text-muted-foreground text-xs">{t("agent-sync.repo.adoptedHint")}</p>
          </div>
          <ul className="border-border divide-border divide-y rounded-md border text-xs">
            {initOutcome.projects.map((project) => (
              <li key={project.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <FolderGit2 className="text-muted-foreground size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate font-mono font-medium">{project.id}</span>
                <ToneBadge tone={project.action === "skipped" ? "muted" : "emerald"}>
                  {t(`agent-sync.repo.adoption.${project.action}`, {
                    defaultValue: project.action,
                  })}
                </ToneBadge>
                <span className="text-muted-foreground w-full text-[11px] break-words">
                  {project.message}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Dialog open={pullOpen} onOpenChange={setPullOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{t("agent-sync.pull.title")}</DialogTitle>
            <DialogDescription>{t("agent-sync.pull.needsConfirm")}</DialogDescription>
          </DialogHeader>

          {pullOutcome !== null && pullOutcome.changed.length > 0 && (
            <div className="space-y-3">
              <p className="text-muted-foreground text-xs">{t("agent-sync.pull.confirmHint")}</p>
              <ul className="border-border divide-border divide-y rounded-md border text-xs">
                {pullOutcome.changed.map((change) => (
                  <li
                    key={`${change.kind}:${change.id}`}
                    className="flex flex-wrap items-center gap-2 px-3 py-2"
                  >
                    <KindIcon kind={change.kind} className="size-6" />
                    <span className="min-w-0 flex-1 truncate font-medium">{change.id}</span>
                    <span className="text-muted-foreground font-mono">{change.version}</span>
                    <ToneBadge tone={change.change === "deleted" ? "destructive" : "sky"}>
                      {PULL_CHANGE_KEYS[change.change]
                        ? t(PULL_CHANGE_KEYS[change.change])
                        : change.change}
                    </ToneBadge>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setPullOpen(false)}>
              {t("agent-sync.common.close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
