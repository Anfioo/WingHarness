import type { AgentTarget } from "@/commands/services/servers/types";

/** One focus request can span profile activation, snapshot restore and xterm mount. */
export class TerminalFocus {
  private target?: AgentTarget;
  private cancelled = false;
  pending?: string;

  request(target?: AgentTarget) {
    this.target = target;
    this.pending = target?.sessionId;
    this.cancelled = false;
  }

  select(sessionId: string, autoSelect: boolean) {
    if (this.cancelled && this.target?.sessionId === sessionId) return false;
    if (this.pending ? this.pending !== sessionId : !autoSelect) return false;
    this.pending = undefined;
    return true;
  }

  cancel() {
    if (this.cancelled) return;
    this.cancelled = true;
    this.pending = undefined;
    return this.target?.displayId ? this.target : undefined;
  }

  matches(target: AgentTarget) {
    return this.target === target && !this.cancelled;
  }
}
