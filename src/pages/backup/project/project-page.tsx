import { AlertTriangle, Loader2 } from "lucide-react";
import { save } from "@tauri-apps/plugin-dialog";
import type { BackupWarning } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useBackupProject, PROJECT_MIN_PASSWORD_LENGTH } from "@/hooks/use-backup-project";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BackupCreateError, ErrorNote } from "@/components/backup/error-note";
import { ProjectProgress } from "@/components/backup/project/project-progress";
import { ProjectRootPicker } from "@/components/backup/project/project-root-picker";
import { formatBytes, projectArchiveName } from "@/components/backup/format";

/** The plan's warnings, translated by code; an unknown code shows as itself. */
function PlanWarnings({ warnings }: { warnings: BackupWarning[] }) {
  const { t } = useAppTranslation();
  if (warnings.length === 0) return null;

  return (
    <ul className="space-y-1 text-xs">
      {warnings.map((warning, index) => (
        <li key={`${warning.code}-${warning.itemId ?? index}`} className="flex items-start gap-1.5">
          <AlertTriangle className="text-muted-foreground mt-0.5 size-3.5 shrink-0" />
          <span>
            {t(`backup.warning.${warning.code}`, {
              defaultValue: warning.code,
            })}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The Project tab: back up one project's `<root>/.wh/db` workspace.
 *
 * Unlike the Back up tab this page never offers a selection: the catalog plan
 * for a project holds exactly one required item, so the page shows its size and
 * either a password form or the "no workspace" state.
 */
export function BackupProjectPage() {
  const { t } = useAppTranslation();
  const project = useBackupProject();

  const chooseOutput = async () => {
    const target = await save({
      defaultPath: projectArchiveName(project.root),
      filters: [{ name: t("backup.title"), extensions: ["whz"] }],
    });
    if (target) project.setOutputPath(target);
  };

  const tooShort =
    project.password.length > 0 && project.password.length < PROJECT_MIN_PASSWORD_LENGTH;
  const mismatch = project.confirm.length > 0 && project.confirm !== project.password;
  const workspacePath = project.root ? `${project.root.replace(/[\\/]+$/, "")}/.wh/db` : "";

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 pb-6">
      <div className="space-y-1">
        <h2 className="text-base font-medium">{t("backup.project.title")}</h2>
        <p className="text-muted-foreground text-sm">{t("backup.project.onlyWorkspace")}</p>
        <p className="text-muted-foreground text-xs">{t("backup.project.vaultNote")}</p>
      </div>

      <ProjectRootPicker
        roots={project.roots}
        value={project.root}
        loading={project.rootsLoading}
        disabled={project.busy}
        onChange={project.setRoot}
        onChoose={() => void project.chooseFolder()}
      />

      {!project.root ? (
        project.rootsLoading ? (
          <div className="text-muted-foreground flex items-center gap-2 rounded-lg border p-4 text-sm">
            <Loader2 className="size-4 animate-spin" />
            {t("backup.loading")}
          </div>
        ) : (
          <div className="text-muted-foreground rounded-lg border border-dashed p-4 text-sm">
            {t("backup.project.empty")}
          </div>
        )
      ) : project.planLoading ? (
        <div className="text-muted-foreground flex items-center gap-2 rounded-lg border p-4 text-sm">
          <Loader2 className="size-4 animate-spin" />
          {t("backup.plan.scanning")}
        </div>
      ) : project.item && project.hasWorkspace ? (
        <div className="space-y-3 rounded-lg border p-4">
          <div className="flex items-start justify-between gap-3">
            <p className="text-muted-foreground text-xs">
              {t(`backup.item.${project.item.id}.note`, { defaultValue: project.item.note })}
            </p>
            <div className="text-muted-foreground shrink-0 text-right text-xs">
              <div>
                {t("backup.plan.size")}: {formatBytes(project.item.size)}
              </div>
              <div>
                {t("backup.plan.files")}: {project.item.fileCount}
              </div>
            </div>
          </div>
          <p className="text-muted-foreground font-mono text-[11px] break-all select-text">
            {workspacePath}
          </p>
          <PlanWarnings warnings={project.warnings} />
        </div>
      ) : project.error ? (
        <BackupCreateError error={project.error} />
      ) : (
        <div
          role="alert"
          className="border-destructive/40 bg-destructive/5 text-foreground flex items-start gap-2 rounded-lg border p-4 text-sm"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div className="min-w-0 space-y-1">
            <p>{t("backup.project.noWorkspace")}</p>
            <p className="text-xs break-all opacity-80">{workspacePath}</p>
          </div>
        </div>
      )}

      {project.root && project.hasWorkspace && (
        <>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="backup-project-password">{t("backup.password.label")}</Label>
              <Input
                id="backup-project-password"
                type="password"
                autoComplete="new-password"
                value={project.password}
                disabled={project.busy}
                aria-invalid={tooShort || undefined}
                aria-describedby={tooShort ? "backup-project-password-error" : undefined}
                onChange={(event) => project.setPassword(event.target.value)}
              />
              {tooShort && (
                <ErrorNote id="backup-project-password-error">
                  {t("backup.password.tooShort")}
                </ErrorNote>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="backup-project-password-confirm">
                {t("backup.password.confirm")}
              </Label>
              <Input
                id="backup-project-password-confirm"
                type="password"
                autoComplete="new-password"
                value={project.confirm}
                disabled={project.busy}
                aria-invalid={mismatch || undefined}
                aria-describedby={mismatch ? "backup-project-password-confirm-error" : undefined}
                onChange={(event) => project.setConfirm(event.target.value)}
              />
              {mismatch && (
                <ErrorNote id="backup-project-password-confirm-error">
                  {t("backup.password.mismatch")}
                </ErrorNote>
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="backup-project-output">{t("backup.create.output")}</Label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id="backup-project-output"
                value={project.outputPath}
                disabled={project.busy}
                placeholder={projectArchiveName(project.root)}
                onChange={(event) => project.setOutputPath(event.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                className="shrink-0"
                disabled={project.busy}
                onClick={() => void chooseOutput()}
              >
                {t("backup.create.choose")}
              </Button>
            </div>
            {!project.outputPath.trim() && (
              <p className="text-muted-foreground text-xs">{t("backup.create.outputRequired")}</p>
            )}
          </div>

          {project.error && <BackupCreateError error={project.error} />}

          {project.busy ? (
            <ProjectProgress
              progress={project.progress}
              cancelling={project.cancelling}
              onCancel={() => void project.cancel()}
            />
          ) : (
            <div className="flex items-center gap-2">
              <Button type="button" disabled={!project.ready} onClick={() => void project.start()}>
                {t("backup.create.start")}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
