import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  serverAgentShellApprove,
  serverAgentShellSetPolicy,
  serverAgentShellState,
  serverAgentShellTakeover,
} from "@/commands/services/servers";
import type { AgentShellSession } from "@/commands/services/servers/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { errorText, serverErrorCodeKey } from "@/lib/servers/format";
import { AgentApprovalCard } from "./agent-approval-card";
import { AgentPolicySelect } from "./agent-policy-select";

type Action = "takeover" | "policy" | "approve";

export function AgentOverlay({
  session,
  ended,
  reason,
  replace,
}: {
  session: AgentShellSession;
  ended: boolean;
  reason: string | null;
  replace: (previous: AgentShellSession, next: AgentShellSession) => void;
}) {
  const { t } = useAppTranslation();
  const { sessionId, takeover, pendingApproval } = session;
  const [busy, setBusy] = useState<Action | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const previousRequest = useRef(pendingApproval);
  useEffect(() => {
    const previous = previousRequest.current;
    previousRequest.current = pendingApproval;
    if (pendingApproval && pendingApproval.requestId !== previous?.requestId) {
      setNotice(null);
      setFailure(null);
    } else if (
      previous &&
      !pendingApproval &&
      !takeover &&
      !busy &&
      Date.now() >= previous.expiresAt
    ) {
      setNotice("servers.agent.overlay.timeoutNotice");
    }
  }, [pendingApproval, takeover, busy]);

  async function perform(action: Action, run: () => Promise<AgentShellSession | void>) {
    if (busy || ended) return;
    setBusy(action);
    setFailure(null);
    try {
      const next = await run();
      replace(session, next ?? (await serverAgentShellState(sessionId)));
      if (action === "policy") setNotice("servers.agent.overlay.policyChangedHint");
    } catch (error) {
      const key = serverErrorCodeKey(error);
      const message = key ? t(key) : errorText(error);
      setFailure(message);
      toast.error(message);
      await serverAgentShellState(sessionId)
        .then((next) => replace(session, next))
        .catch(() => {});
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="bg-card border-border flex max-h-[60%] shrink-0 flex-col gap-2 overflow-auto border-b px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">{t("servers.agent.title")}</Badge>
        <bdi className="min-w-0 flex-1 truncate font-medium" title={session.title}>
          {session.title}
        </bdi>
        {ended ? (
          <span role="status" className="text-muted-foreground break-words">
            {t("servers.agent.overlay.sessionEnded")} {reason}
          </span>
        ) : (
          <>
            <span className="text-muted-foreground">
              {takeover
                ? t("servers.agent.overlay.takenOverHint")
                : t("servers.agent.overlay.aiControlHint")}
            </span>
            <AgentPolicySelect
              policy={session.policy}
              disabled={!!busy}
              onChange={(policy) =>
                void perform("policy", () => serverAgentShellSetPolicy(sessionId, policy))
              }
            />
            <Button
              variant={takeover ? "default" : "outline"}
              size="sm"
              aria-pressed={takeover}
              disabled={!!busy}
              onClick={() =>
                void perform("takeover", () => serverAgentShellTakeover(sessionId, !takeover))
              }
            >
              {takeover
                ? t("servers.agent.overlay.takeoverOff")
                : t("servers.agent.overlay.takeoverOn")}
            </Button>
          </>
        )}
      </div>
      {!ended && failure && (
        <p role="alert" className="text-destructive">
          {failure}
        </p>
      )}
      {!ended && notice && !pendingApproval && (
        <p role="status" className="text-muted-foreground">
          {t(notice)}
        </p>
      )}
      {!ended && !takeover && pendingApproval && (
        <AgentApprovalCard
          key={pendingApproval.requestId}
          request={pendingApproval}
          disabled={!!busy}
          sending={busy === "approve"}
          onAnswer={(allow) =>
            void perform("approve", async () => {
              await serverAgentShellApprove(sessionId, pendingApproval.requestId, allow);
              setNotice(allow ? null : "servers.agent.overlay.deniedNotice");
            })
          }
        />
      )}
    </section>
  );
}
