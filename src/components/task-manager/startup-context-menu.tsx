import { Copy, FolderOpen, Power } from "lucide-react";
import { toast } from "sonner";
import { revealPath, type StartupItem } from "@/commands";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useAppTranslation } from "@/hooks/use-app-translation";

type Translate = (key: string, options?: Record<string, unknown>) => string;

export type StartupMenuEntry = {
  id: string;
  label: string;
  icon: typeof Power;
  disabled: boolean;
  onSelect: () => void;
};

/** The row actions shared by the right-click menu and the More button. */
export function startupMenuEntries({
  item,
  pending,
  onToggle,
  t,
}: {
  item: StartupItem;
  pending: boolean;
  onToggle: (enabled: boolean) => void;
  t: Translate;
}): StartupMenuEntry[] {
  return [
    {
      id: "toggle",
      label: t(
        item.enabled ? "taskManager.startup.actions.disable" : "taskManager.startup.actions.enable"
      ),
      icon: Power,
      disabled: Boolean(item.blocked) || pending,
      onSelect: () => onToggle(!item.enabled),
    },
    {
      id: "openLocation",
      label: t("taskManager.startup.actions.openLocation"),
      icon: FolderOpen,
      disabled: !item.path,
      onSelect: () => {
        if (!item.path) return;
        void revealPath(item.path).catch(() => {
          toast.error(t("taskManager.error.internal"));
        });
      },
    },
    {
      id: "copyCommand",
      label: t("taskManager.startup.actions.copyCommand"),
      icon: Copy,
      disabled: false,
      onSelect: () => {
        void (async () => {
          try {
            await navigator.clipboard.writeText(item.command);
            toast.success(t("taskManager.startup.toast.commandCopied"));
          } catch {
            toast.error(t("taskManager.toast.copyFailed"));
          }
        })();
      },
    },
  ];
}

export function StartupContextMenu({
  item,
  pending,
  children,
  onToggle,
}: {
  item: StartupItem;
  pending: boolean;
  children: React.ReactNode;
  onToggle: (enabled: boolean) => void;
}) {
  const { t } = useAppTranslation();
  const entries = startupMenuEntries({ item, pending, onToggle, t });
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        {entries.map((entry) => {
          const Icon = entry.icon;
          return (
            <ContextMenuItem key={entry.id} disabled={entry.disabled} onSelect={entry.onSelect}>
              <Icon />
              {entry.label}
            </ContextMenuItem>
          );
        })}
      </ContextMenuContent>
    </ContextMenu>
  );
}
