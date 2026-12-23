import { useEffect, useState } from "react";
import type { AgentPendingApproval } from "@/commands/services/servers/types";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";

export function AgentApprovalCard({
  request,
  disabled,
  sending,
  onAnswer,
}: {
  request: AgentPendingApproval;
  disabled: boolean;
  sending: boolean;
  onAnswer: (allow: boolean) => void;
}) {
  const { t } = useAppTranslation();
  const { expiresAt } = request;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (time >= expiresAt) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return (
    <section className="border-border bg-background flex flex-col gap-2 rounded-md border p-2">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="me-auto">{t("servers.agent.overlay.approvalTitle")}</strong>
        <span className="text-muted-foreground tabular-nums">
          {sending
            ? t("servers.agent.overlay.approvalSending")
            : seconds
              ? t("servers.agent.overlay.approvalCountdown", { seconds })
              : t("servers.agent.overlay.timeoutNotice")}
        </span>
      </div>
      <pre
        dir="ltr"
        tabIndex={0}
        className="bg-muted max-h-32 overflow-auto rounded p-2 font-mono break-words whitespace-pre-wrap"
      >
        {request.command}
      </pre>
      <div className="flex justify-end gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || !seconds}
          onClick={() => onAnswer(false)}
        >
          {t("servers.agent.overlay.approvalDeny")}
        </Button>
        <Button size="sm" disabled={disabled || !seconds} onClick={() => onAnswer(true)}>
          {t("servers.agent.overlay.approvalAllow")}
        </Button>
      </div>
    </section>
  );
}
