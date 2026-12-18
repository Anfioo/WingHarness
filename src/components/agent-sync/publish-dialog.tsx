// The publish dialog: run the checker first, then commit the metadata and the
// asset files. Blocked findings disable the submit button; warnings need an
// explicit confirmation. The dialog never bypasses the checker.

import { AlertTriangle, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  agentSyncErrorKey,
  isAgentSyncError,
  type AgentSyncActionError,
  type AssetSummary,
  type Bump,
  type CheckReport,
  type PublishOutcome,
  type PublishRequest,
  type PushOutcome,
} from "@/commands";
import { CheckReport as CheckReportView } from "@/components/agent-sync/check-report";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useAppTranslation } from "@/hooks/use-app-translation";

/** The store the dialog publishes into: global or one project store. */
export type PublishBackend = {
  check: (request: PublishRequest) => Promise<CheckReport>;
  publish: (request: PublishRequest) => Promise<PublishOutcome>;
  push: () => Promise<PushOutcome>;
};

export type PublishDialogProps = {
  asset: AssetSummary | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  backend: PublishBackend;
  /** Called after a commit or an abort so the page refreshes its data. */
  onChanged: () => void;
};

const BUMPS: { value: Bump; labelKey: string }[] = [
  { value: "patch", labelKey: "agent-sync.publish.bumpPatch" },
  { value: "minor", labelKey: "agent-sync.publish.bumpMinor" },
  { value: "major", labelKey: "agent-sync.publish.bumpMajor" },
];

/** Returns the version the next publish would carry, without touching the backend. */
function nextVersion(version: string, bump: Bump): string {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return version;

  let major = Number(match[1]);
  let minor = Number(match[2]);
  let patch = Number(match[3]);

  if (bump === "major") {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (bump === "minor") {
    minor += 1;
    patch = 0;
  } else {
    patch += 1;
  }

  return `${major}.${minor}.${patch}`;
}

export function PublishDialog({
  asset,
  open,
  onOpenChange,
  backend,
  onChanged,
}: PublishDialogProps) {
  const { t } = useAppTranslation();
  const [subject, setSubject] = useState("");
  const [bump, setBump] = useState<Bump>("patch");
  const [allowSecrets, setAllowSecrets] = useState(false);
  const [confirmWarnings, setConfirmWarnings] = useState(false);
  const [report, setReport] = useState<CheckReport | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<AgentSyncActionError | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<AgentSyncActionError | null>(null);
  const [outcome, setOutcome] = useState<PublishOutcome | null>(null);
  const [pushBusy, setPushBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSubject("");
    setBump("patch");
    setAllowSecrets(false);
    setConfirmWarnings(false);
    setReport(null);
    setChecking(false);
    setCheckError(null);
    setPublishing(false);
    setPublishError(null);
    setOutcome(null);
    setPushBusy(false);
  }, [open, asset?.kind, asset?.id]);

  if (asset === null) return null;

  const isPendingRetry = asset.state === "pending";
  const previewVersion = isPendingRetry ? asset.version : nextVersion(asset.version, bump);
  const blockedCount = report?.blocked.length ?? 0;
  const warningCount = report?.warnings.length ?? 0;
  const canPublish =
    report !== null &&
    blockedCount === 0 &&
    (warningCount === 0 || confirmWarnings) &&
    !publishing &&
    !checking;

  const buildRequest = (): PublishRequest => ({
    kind: asset.kind,
    id: asset.id,
    subject: subject.trim() === "" ? null : subject.trim(),
    bump,
    allowSecrets,
  });

  const reportError = (cause: unknown, setter: (code: AgentSyncActionError) => void) => {
    console.error("Agent-sync publish action failed:", cause);
    setter(isAgentSyncError(cause) ? cause.code : "unknown");
    toast.error(t(agentSyncErrorKey(isAgentSyncError(cause) ? cause.code : "unknown")));
  };

  const handleCheck = async () => {
    setChecking(true);
    setCheckError(null);
    setPublishError(null);
    setOutcome(null);
    setConfirmWarnings(false);

    try {
      const next = await backend.check(buildRequest());
      setReport(next);
    } catch (cause: unknown) {
      setReport(null);
      reportError(cause, setCheckError);
    } finally {
      setChecking(false);
    }
  };

  const handlePublish = async () => {
    if (!canPublish) return;

    setPublishing(true);
    setPublishError(null);

    try {
      const result = await backend.publish(buildRequest());
      setOutcome(result);
      onChanged();

      if (result.pending) {
        toast.warning(t("agent-sync.publish.pending"));
      } else {
        // Publishing is local by design; the Push action uploads on demand.
        toast.success(t("agent-sync.publish.publishedLocal"));
        onOpenChange(false);
      }
    } catch (cause: unknown) {
      reportError(cause, setPublishError);
    } finally {
      setPublishing(false);
    }
  };

  const handlePush = async () => {
    setPushBusy(true);

    try {
      const result = await backend.push();
      if (result.pushed) {
        toast.success(t("agent-sync.publish.ready"));
        onChanged();
        onOpenChange(false);
      } else {
        toast.warning(t("agent-sync.repo.pushNothing"));
      }
    } catch (cause: unknown) {
      reportError(cause, setPublishError);
    } finally {
      setPushBusy(false);
    }
  };

  const busy = publishing || pushBusy;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        showCloseButton={!busy}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (busy) event.preventDefault();
        }}
        className="flex max-h-[85vh] flex-col overflow-hidden sm:max-w-2xl"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>
            {t("agent-sync.publish.title")} · {asset.name || asset.id}
          </DialogTitle>
          <DialogDescription>{t("agent-sync.publish.description")}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {outcome === null && (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="agent-sync-publish-subject">
                    {t("agent-sync.publish.subject")}
                  </Label>
                  <Input
                    id="agent-sync-publish-subject"
                    value={subject}
                    placeholder={t("agent-sync.publish.subjectPlaceholder")}
                    onChange={(event) => setSubject(event.target.value)}
                    disabled={publishing}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="agent-sync-publish-bump">{t("agent-sync.publish.bump")}</Label>
                  <Select
                    value={bump}
                    onValueChange={(value) => setBump(value as Bump)}
                    disabled={publishing || isPendingRetry}
                  >
                    <SelectTrigger id="agent-sync-publish-bump" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {BUMPS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {t(option.labelKey)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid gap-1.5 text-xs sm:grid-cols-2">
                <div>
                  <span className="text-muted-foreground">
                    {t("agent-sync.publish.currentVersion")}
                  </span>
                  <span className="ml-2 font-mono">{asset.version}</span>
                </div>
                <div>
                  <span className="text-muted-foreground">
                    {t("agent-sync.publish.nextVersion")}
                  </span>
                  <span className="ml-2 font-mono">{previewVersion}</span>
                </div>
              </div>

              {isPendingRetry && (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  {t("agent-sync.publish.pendingRetryHint")}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleCheck()}
                  disabled={checking || publishing}
                >
                  <ShieldCheck />
                  {checking ? t("agent-sync.publish.checking") : t("agent-sync.publish.check")}
                </Button>
                {report !== null && blockedCount === 0 && (
                  <span className="text-xs text-emerald-700 dark:text-emerald-400">
                    {t("agent-sync.publish.checked")}
                  </span>
                )}
              </div>

              {checkError !== null && (
                <p className="text-foreground flex items-start gap-1.5 text-xs break-words">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
                  <span className="min-w-0 flex-1">{t(agentSyncErrorKey(checkError))}</span>
                </p>
              )}

              {report !== null && <CheckReportView report={report} />}

              {blockedCount > 0 && (
                <div className="border-destructive/40 bg-destructive/5 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red-600 dark:text-red-400" />
                  <span className="text-foreground min-w-0 flex-1 break-words">
                    {t("agent-sync.publish.blockedHint")}
                  </span>
                </div>
              )}

              {warningCount > 0 && (
                <div className="flex items-center gap-2 text-sm">
                  <Switch
                    id="agent-sync-publish-warnings"
                    checked={confirmWarnings}
                    onCheckedChange={setConfirmWarnings}
                    disabled={publishing}
                  />
                  <Label htmlFor="agent-sync-publish-warnings">
                    {t("agent-sync.publish.warningsConfirm")}
                  </Label>
                </div>
              )}

              <div className="flex items-center gap-2 text-sm">
                <Switch
                  id="agent-sync-publish-secrets"
                  checked={allowSecrets}
                  onCheckedChange={setAllowSecrets}
                  disabled={publishing}
                />
                <Label htmlFor="agent-sync-publish-secrets">
                  {t("agent-sync.publish.allowSecrets")}
                </Label>
              </div>

              {publishError !== null && (
                <p className="text-foreground flex items-start gap-1.5 text-xs break-words">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
                  <span className="min-w-0 flex-1">{t(agentSyncErrorKey(publishError))}</span>
                </p>
              )}
            </>
          )}

          {outcome !== null && (
            <div className="space-y-2 rounded-lg border px-3 py-2 text-sm">
              <p className="font-medium">{t("agent-sync.publish.outcome")}</p>
              {outcome.pending && (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  {t("agent-sync.publish.pending")}
                </p>
              )}
              {!outcome.pending && (
                <p className="text-muted-foreground text-xs">{t("agent-sync.publish.localOnly")}</p>
              )}
              <dl className="grid gap-1 text-xs sm:grid-cols-2">
                <div>
                  <dt className="text-muted-foreground">
                    {t("agent-sync.assets.columns.version")}
                  </dt>
                  <dd className="font-mono">{outcome.version}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("agent-sync.publish.metaCommit")}</dt>
                  <dd className="font-mono">{outcome.metaCommit.slice(0, 7)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("agent-sync.publish.assetCommit")}</dt>
                  <dd className="font-mono">
                    {outcome.assetCommit === null
                      ? t("agent-sync.repo.none")
                      : outcome.assetCommit.slice(0, 7)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("agent-sync.publish.pushState")}</dt>
                  <dd>{t("agent-sync.publish.localOnly")}</dd>
                </div>
              </dl>
              {publishError !== null && (
                <p className="text-foreground flex items-start gap-1.5 text-xs break-words">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
                  <span className="min-w-0 flex-1">{t(agentSyncErrorKey(publishError))}</span>
                </p>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0 flex-wrap">
          {outcome === null ? (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)} disabled={publishing}>
                {t("agent-sync.common.cancel")}
              </Button>
              <Button
                onClick={() => void handlePublish()}
                disabled={!canPublish}
                title={
                  report === null
                    ? t("agent-sync.publish.checkRequired")
                    : blockedCount > 0
                      ? t("agent-sync.publish.blockedHint")
                      : undefined
                }
              >
                {publishing ? t("agent-sync.publish.publishing") : t("agent-sync.publish.publish")}
              </Button>
            </>
          ) : (
            <>
              {!outcome.pending && !outcome.pushed && (
                <Button variant="outline" onClick={() => void handlePush()} disabled={pushBusy}>
                  {pushBusy ? t("agent-sync.repo.pushing") : t("agent-sync.publish.retryPush")}
                </Button>
              )}
              <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
                {t("agent-sync.common.close")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
