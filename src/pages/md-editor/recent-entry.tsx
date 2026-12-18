import { FileText } from "lucide-react";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import type { MdRecentEntry } from "./types";

/**
 * The tail of the parent directory, so two same-named files in deep folders
 * stay distinguishable without showing the whole path on the row.
 */
function parentDirectoryTail(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 1) return "/";
  const directories = parts.slice(0, -1);
  const tail = directories.slice(-2).join("/");
  return directories.length > 2 ? `…/${tail}` : tail;
}

/**
 * One recent-file row, shared by the empty page and the tab bar menu: the icon
 * lines up with the name, and the directory plus any missing state sits on the
 * second line so the file name stays readable at a glance.
 */
export function RecentEntryContent({
  entry,
  className,
}: {
  entry: MdRecentEntry;
  className?: string;
}): React.JSX.Element {
  const { t } = useAppTranslation();
  const location = parentDirectoryTail(entry.path);

  return (
    <span className={cn("flex min-w-0 flex-1 items-start gap-2", className)}>
      <FileText className="text-muted-foreground mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="text-foreground block truncate text-xs">{entry.name}</span>
        <span className="text-muted-foreground flex min-w-0 items-center gap-1 text-[11px]">
          <span className="min-w-0 truncate">{location}</span>
          {entry.missing && <span className="shrink-0">· {t("mdEditor.recent.missing")}</span>}
        </span>
      </span>
    </span>
  );
}
