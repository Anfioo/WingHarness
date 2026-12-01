import { useMemo } from "react";
import { FolderOpen, Loader2 } from "lucide-react";
import type { ProjectEntry } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { fileName } from "../format";

type ProjectRootPickerProps = {
  roots: ProjectEntry[];
  value: string;
  loading: boolean;
  disabled?: boolean;
  onChange: (root: string) => void;
  onChoose: () => void;
};

/**
 * The project root: the recent list, plus a folder picker for a project the
 * list has never seen. A picked folder only joins this page's candidates; it
 * is not written back to `projects.json`.
 */
export function ProjectRootPicker({
  roots,
  value,
  loading,
  disabled = false,
  onChange,
  onChoose,
}: ProjectRootPickerProps) {
  const { t } = useAppTranslation();

  // A folder picked here is not in the recent list yet, but the select still
  // has to show it as chosen.
  const options = useMemo(() => {
    if (!value || roots.some((entry) => entry.path === value)) return roots;
    return [{ path: value, name: fileName(value), openedAt: 0 }, ...roots];
  }, [roots, value]);

  return (
    <div className="space-y-1.5">
      <Label htmlFor="backup-project-root">{t("backup.project.root")}</Label>
      <div className="flex flex-wrap gap-2">
        {options.length > 0 ? (
          <Select value={value || undefined} disabled={disabled} onValueChange={onChange}>
            <SelectTrigger id="backup-project-root" className="min-w-0 flex-1">
              <SelectValue placeholder={t("backup.project.empty")} />
            </SelectTrigger>
            <SelectContent>
              {options.map((entry) => (
                <SelectItem key={entry.path} value={entry.path}>
                  {entry.name || entry.path}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <div
            id="backup-project-root"
            className="text-muted-foreground flex h-9 min-w-0 flex-1 items-center text-sm"
          >
            {loading ? <Loader2 className="size-4 animate-spin" /> : t("backup.project.empty")}
          </div>
        )}
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          onClick={onChoose}
          className="shrink-0"
        >
          <FolderOpen />
          {t("backup.project.choose")}
        </Button>
      </div>
      {value && (
        <p className="text-muted-foreground truncate text-xs" title={value}>
          {value}
        </p>
      )}
    </div>
  );
}
