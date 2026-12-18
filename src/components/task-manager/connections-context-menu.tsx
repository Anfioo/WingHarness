// The right-click menu of one connection: pin or unpin its local port, reveal
// its process, end that process, reset an established IPv4 TCP connection, and
// copy an endpoint. A placeholder offers only the unpin action.

import {
  ArrowUpRight,
  Copy,
  ShieldAlert,
  Skull,
  Star,
  StarOff,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import type { ConnectionRow } from "@/lib/task-manager/connection-rows";
import type { ProcessRow } from "@/commands";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { connectionEndpoint } from "@/hooks/use-task-manager-connections";

type Translate = (key: string, options?: Record<string, unknown>) => string;

export type ConnectionMenuEntry =
  | {
      kind: "item";
      id: string;
      label: string;
      icon: LucideIcon;
      disabled?: boolean;
      variant?: "destructive";
      onSelect: () => void;
    }
  | { kind: "separator"; id: string }
  | { kind: "hint"; id: string; text: string };

/** The row actions shared by the right-click menu and the More button. */
export function connectionMenuEntries({
  connection,
  process,
  serviceReady,
  pinned,
  onTogglePin,
  onReveal,
  onKill,
  onClose,
  t,
}: {
  connection: ConnectionRow;
  process: ProcessRow | undefined;
  serviceReady: boolean;
  pinned: boolean;
  onTogglePin: (port: number) => void;
  onReveal: (connection: ConnectionRow) => void;
  onKill: (connection: ConnectionRow, process: ProcessRow) => void;
  onClose: (connection: ConnectionRow) => void;
  t: Translate;
}): ConnectionMenuEntry[] {
  const placeholder = connection.placeholder === true;
  const closable =
    connection.protocol === "tcp" && !connection.ipv6 && connection.state === "established";
  const closeHint = !closable
    ? t("taskManager.connections.hints.closeUnsupported")
    : !serviceReady
      ? t("taskManager.connections.hints.closeNeedsService")
      : null;

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("taskManager.connections.toast.endpointCopied"));
    } catch {
      toast.error(t("taskManager.connections.toast.copyFailed"));
    }
  };

  const entries: ConnectionMenuEntry[] = [
    {
      kind: "item",
      id: "pin",
      label: t(
        pinned ? "taskManager.connections.actions.unpin" : "taskManager.connections.actions.pin",
        { port: connection.localPort }
      ),
      icon: pinned ? StarOff : Star,
      onSelect: () => onTogglePin(connection.localPort),
    },
  ];

  if (placeholder) return entries;

  entries.push(
    { kind: "separator", id: "pin-sep" },
    {
      kind: "item",
      id: "gotoProcess",
      label: t("taskManager.connections.actions.gotoProcess"),
      icon: ArrowUpRight,
      onSelect: () => onReveal(connection),
    },
    {
      kind: "item",
      id: "killProcess",
      label: t("taskManager.connections.actions.killProcess"),
      icon: Skull,
      variant: "destructive",
      disabled: !process || connection.pid <= 4,
      onSelect: () => {
        if (process) onKill(connection, process);
      },
    },
    {
      kind: "item",
      id: "close",
      label: t("taskManager.connections.actions.close"),
      icon: XCircle,
      disabled: !closable || !serviceReady,
      onSelect: () => onClose(connection),
    }
  );

  if (closeHint || !process) {
    entries.push({
      kind: "hint",
      id: "close-hint",
      text: closeHint ?? t("taskManager.connections.hints.processExited"),
    });
  }

  entries.push(
    { kind: "separator", id: "copy-sep" },
    {
      kind: "item",
      id: "copyLocal",
      label: t("taskManager.connections.actions.copyLocal"),
      icon: Copy,
      onSelect: () =>
        void copy(
          connectionEndpoint(connection.localAddress, connection.localPort, connection.ipv6)
        ),
    },
    {
      kind: "item",
      id: "copyRemote",
      label: t("taskManager.connections.actions.copyRemote"),
      icon: Copy,
      disabled: connection.remoteAddress === null,
      onSelect: () => {
        if (connection.remoteAddress === null) return;
        void copy(
          connectionEndpoint(connection.remoteAddress, connection.remotePort, connection.ipv6)
        );
      },
    }
  );

  return entries;
}

export function ConnectionsContextMenu({
  connection,
  process,
  serviceReady,
  pinned,
  onTogglePin,
  onReveal,
  onKill,
  onClose,
  children,
}: {
  connection: ConnectionRow;
  process: ProcessRow | undefined;
  serviceReady: boolean;
  pinned: boolean;
  onTogglePin: (port: number) => void;
  onReveal: (connection: ConnectionRow) => void;
  onKill: (connection: ConnectionRow, process: ProcessRow) => void;
  onClose: (connection: ConnectionRow) => void;
  children: React.ReactNode;
}) {
  const { t } = useAppTranslation();
  const entries = connectionMenuEntries({
    connection,
    process,
    serviceReady,
    pinned,
    onTogglePin,
    onReveal,
    onKill,
    onClose,
    t,
  });

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-60">
        {entries.map((entry) => {
          if (entry.kind === "separator") {
            return <ContextMenuSeparator key={entry.id} />;
          }
          if (entry.kind === "hint") {
            return (
              <ContextMenuLabel
                key={entry.id}
                className="text-muted-foreground flex items-start gap-2 text-xs font-normal"
              >
                <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
                <span className="whitespace-normal">{entry.text}</span>
              </ContextMenuLabel>
            );
          }
          const Icon = entry.icon;
          return (
            <ContextMenuItem
              key={entry.id}
              variant={entry.variant}
              disabled={entry.disabled}
              onSelect={entry.onSelect}
            >
              <Icon />
              {entry.label}
            </ContextMenuItem>
          );
        })}
      </ContextMenuContent>
    </ContextMenu>
  );
}
