import { Copy, Image as ImageIcon } from "lucide-react";
import { toast } from "sonner";
import { openProjectIconDialog } from "@/components/git/project-icon-dialog";
import { ProjectIconMark, type ProjectIconMarkProps } from "@/components/git/project-icon";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useAppTranslation } from "@/hooks/use-app-translation";

type ProjectIconMenuProps = ProjectIconMarkProps & {
  /** Directory the icon belongs to; used by the detail dialog to probe and cache. */
  path: string;
};

/** A project icon tile with its own context menu: view details or copy the URL. */
export function ProjectIconMenu({ path, name, icon, ...markProps }: ProjectIconMenuProps) {
  const { t } = useAppTranslation();

  const copyUrl = () => {
    if (!icon) return;
    void navigator.clipboard.writeText(icon.src).then(
      () => toast.success(t("projectIcon.toast.urlCopied")),
      (error: unknown) => {
        console.error("Failed to copy the project icon URL:", error);
        toast.error(t("projectIcon.toast.copyFailed"));
      }
    );
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <span className="inline-flex shrink-0 rounded-md">
          <ProjectIconMark name={name} icon={icon} {...markProps} />
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => openProjectIconDialog(path, name)}>
          <ImageIcon className="size-3.5" />
          {t("projectIcon.menu.view")}
        </ContextMenuItem>
        <ContextMenuItem disabled={!icon} onSelect={copyUrl}>
          <Copy className="size-3.5" />
          {t("projectIcon.menu.copyUrl")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
