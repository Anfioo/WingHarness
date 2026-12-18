import { useId, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, RotateCw } from "lucide-react";
import { greet, runProgressDemo } from "@/commands";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { useAppTranslation } from "@/hooks/use-app-translation";

type ProgressPhase = "idle" | "starting" | "running" | "done" | "failed";

type GreetResult = { kind: "success"; text: string } | { kind: "error" } | null;

export default function PrivateRegistryPage() {
  const { t } = useAppTranslation();
  const baseId = useId();
  const nameId = `${baseId}-name`;
  const nameErrorId = `${baseId}-name-error`;
  const greetTitleId = `${baseId}-greet-title`;
  const progressTitleId = `${baseId}-progress-title`;

  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<GreetResult>(null);

  const [phase, setPhase] = useState<ProgressPhase>("idle");
  const [progress, setProgress] = useState(0);
  const [progressMessage, setProgressMessage] = useState("");
  const [running, setRunning] = useState(false);

  const handleRunProgress = async () => {
    setRunning(true);
    setPhase("starting");
    setProgress(0);
    setProgressMessage("");
    try {
      await runProgressDemo((payload) => {
        const percent =
          payload.total > 0
            ? Math.min(100, Math.max(0, Math.round((payload.current / payload.total) * 100)))
            : 0;
        setProgress(percent);
        setProgressMessage(payload.message);
        setPhase(payload.current >= payload.total ? "done" : "running");
      });
      setPhase((current) => (current === "failed" ? current : "done"));
    } catch (error) {
      console.error("Failed to run progress demo:", error);
      setPhase("failed");
    } finally {
      setRunning(false);
    }
  };

  const submitName = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setNameError(t("privateRegistry.nameRequired"));
      return;
    }

    setNameError(null);
    setSubmitting(true);
    setResult(null);
    try {
      const reply = await greet({ name: trimmed });
      setResult({ kind: "success", text: reply });
    } catch (error) {
      console.error("Failed to call greet command:", error);
      setResult({ kind: "error" });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitName(name);
  };

  const progressStatusLabel =
    phase === "idle"
      ? t("privateRegistry.progressIdle")
      : phase === "starting"
        ? t("privateRegistry.progressStarting")
        : phase === "running"
          ? t("privateRegistry.progressRunning")
          : phase === "done"
            ? t("privateRegistry.progressDone")
            : t("privateRegistry.progressFailedStatus");

  const progressDetail =
    phase === "failed" ? t("privateRegistry.progressFailedDetail") : progressMessage;

  const progressButtonLabel = running
    ? t("privateRegistry.progressRunning")
    : phase === "done" || phase === "failed"
      ? t("privateRegistry.progressAgain")
      : t("privateRegistry.progressStart");

  return (
    <AppShell>
      <section className="flex w-full max-w-2xl min-w-0 flex-col gap-4">
        <header className="flex min-w-0 flex-col gap-1">
          <h2 className="text-lg font-semibold">{t("privateRegistry.title")}</h2>
          <p className="text-foreground text-sm">{t("privateRegistry.intro")}</p>
        </header>

        <section
          aria-labelledby={greetTitleId}
          className="border-border flex min-w-0 flex-col gap-2 border-t pt-4"
        >
          <h3 id={greetTitleId} className="text-sm font-medium">
            {t("privateRegistry.greetTitle")}
          </h3>
          <p className="text-muted-foreground text-xs">{t("privateRegistry.greetDescription")}</p>

          <form className="flex min-w-0 flex-col gap-2" onSubmit={handleSubmit}>
            <div className="flex min-w-0 flex-col gap-1">
              <Label htmlFor={nameId} className="text-sm font-medium">
                {t("privateRegistry.nameLabel")}
              </Label>
              <Input
                id={nameId}
                value={name}
                onChange={(event) => {
                  setName(event.currentTarget.value);
                  if (nameError) setNameError(null);
                }}
                placeholder={t("privateRegistry.namePlaceholder")}
                disabled={submitting}
                aria-invalid={nameError ? true : undefined}
                aria-describedby={nameError ? nameErrorId : undefined}
              />
              {nameError && (
                <p
                  id={nameErrorId}
                  role="alert"
                  className="text-foreground flex items-start gap-1.5 text-xs"
                >
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{nameError}</span>
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="submit"
                disabled={submitting}
                className="focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
              >
                {submitting && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
                {submitting ? t("privateRegistry.sending") : t("privateRegistry.send")}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={submitting || (!name && !result && !nameError)}
                className="focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
                onClick={() => {
                  setName("");
                  setNameError(null);
                  setResult(null);
                }}
              >
                {t("privateRegistry.clear")}
              </Button>
            </div>
          </form>

          {result &&
            (result.kind === "success" ? (
              <div
                role="status"
                className="border-border bg-muted/40 min-w-0 rounded-md border p-3 text-sm"
              >
                <p className="text-foreground mb-1 flex items-center gap-1.5 font-medium">
                  <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                  {t("privateRegistry.resultTitle")}
                </p>
                <p className="text-foreground [overflow-wrap:anywhere] whitespace-pre-wrap">
                  {result.text}
                </p>
              </div>
            ) : (
              <div
                role="alert"
                className="border-border flex min-w-0 flex-wrap items-start gap-2 rounded-md border p-3 text-sm"
              >
                <AlertTriangle
                  className="text-foreground mt-0.5 size-4 shrink-0"
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1 space-y-2">
                  <p className="text-foreground [overflow-wrap:anywhere]">
                    {t("privateRegistry.greetFailed")}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={submitting}
                    className="focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
                    onClick={() => void submitName(name)}
                  >
                    <RotateCw className="size-3.5" aria-hidden="true" />
                    {t("privateRegistry.retry")}
                  </Button>
                </div>
              </div>
            ))}
        </section>

        <section
          aria-labelledby={progressTitleId}
          className="border-border flex min-w-0 flex-col gap-2 border-t pt-4"
        >
          <h3 id={progressTitleId} className="text-sm font-medium">
            {t("privateRegistry.progressTitle")}
          </h3>
          <p className="text-muted-foreground text-xs">
            {t("privateRegistry.progressDescription")}
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              onClick={() => void handleRunProgress()}
              disabled={running}
              className="focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              {running && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
              {progressButtonLabel}
            </Button>
          </div>

          <div className="flex min-w-0 flex-col gap-2 pt-1">
            <div className="flex items-center justify-between gap-3">
              <span
                role="status"
                aria-live="polite"
                className="text-muted-foreground min-w-0 text-xs"
              >
                {progressStatusLabel}
              </span>
              <span className="text-foreground shrink-0 text-xs tabular-nums" aria-hidden="true">
                {progress}%
              </span>
            </div>
            <Progress
              value={progress}
              aria-labelledby={progressTitleId}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress}
              aria-valuetext={t("privateRegistry.progressValue", { percent: progress })}
            />
            {progressDetail && (
              <p className="text-foreground text-sm [overflow-wrap:anywhere] whitespace-pre-wrap">
                {progressDetail}
              </p>
            )}
          </div>
        </section>
      </section>
    </AppShell>
  );
}
