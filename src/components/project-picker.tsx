import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, FolderGit2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  projectRecentList,
  projectSetActive,
  setActiveProject,
  type ProjectEntry,
} from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { openProjectHome } from "@/lib/project-routes";
import { cn } from "@/lib/utils";

interface PickerOption {
  path: string;
  name: string;
  /** The shortest trailing parent path that tells same-named projects apart. */
  distinguisher: string | null;
}

function pathSegments(path: string): { separator: string; segments: string[] } {
  const trimmed = path.replace(/[\\/]+$/, "");
  const separator = trimmed.includes("\\") ? "\\" : "/";
  return { separator, segments: trimmed.split(/[\\/]+/).filter(Boolean) };
}

function nameFromPath(path: string): string {
  const { segments } = pathSegments(path);
  return segments[segments.length - 1] || path;
}

function decorateProjects(recents: readonly ProjectEntry[]): PickerOption[] {
  const names = recents.map((project) => project.name.trim() || nameFromPath(project.path));
  const counts = new Map<string, number>();
  for (const name of names) {
    const key = name.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return recents.map((project, index) => {
    const name = names[index];
    if ((counts.get(name.toLowerCase()) ?? 0) < 2) {
      return { path: project.path, name, distinguisher: null };
    }
    const { separator, segments } = pathSegments(project.path);
    const parent = segments.slice(0, -1);
    if (parent.length === 0) return { path: project.path, name, distinguisher: null };
    const siblings = recents.filter(
      (_, otherIndex) =>
        otherIndex !== index && names[otherIndex].toLowerCase() === name.toLowerCase()
    );
    let levels = 1;
    while (levels < parent.length) {
      const tail = parent.slice(-levels).join("/").toLowerCase();
      const conflict = siblings.some((other) => {
        const otherParent = pathSegments(other.path).segments.slice(0, -1);
        return otherParent.slice(-levels).join("/").toLowerCase() === tail;
      });
      if (!conflict) break;
      levels += 1;
    }
    const take = parent.slice(-levels);
    const distinguisher = `${take.length < parent.length ? "…" : ""}${separator}${take.join(separator)}`;
    return { path: project.path, name, distinguisher };
  });
}

/**
 * The project a page without a window of its own works on — the file preview,
 * the AI config sync and the database page.
 *
 * Choosing here does two things: it sets the module-level active project the
 * command wrappers read, and it records the choice as the app-wide active one,
 * so opening another of these pages starts where this one left off. With no
 * project opened yet it says so and points at the picker page.
 */
export function ProjectPicker({
  value,
  onChange,
  className,
}: {
  value: string;
  onChange: (root: string) => void;
  className?: string;
}) {
  const { t } = useAppTranslation();
  // `null` means nothing has loaded yet; an empty list is a real answer.
  const [recents, setRecents] = useState<ProjectEntry[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const requestRef = useRef(0);

  const load = useCallback(() => {
    const request = ++requestRef.current;
    setLoading(true);
    void projectRecentList()
      .then((list) => {
        if (request !== requestRef.current) return;
        setRecents(list);
        setFailed(false);
      })
      .catch((error: unknown) => {
        if (request !== requestRef.current) return;
        console.error("Failed to load recent projects:", error);
        setFailed(true);
      })
      .finally(() => {
        if (request === requestRef.current) setLoading(false);
      });
  }, []);

  // A project opened in the meantime should appear without a reload; focus is
  // the only moment this can change without this page doing it.
  useEffect(() => {
    load();
    const refresh = () => load();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  const choose = useCallback(
    (root: string) => {
      setActiveProject(root);
      void projectSetActive(root).catch(() => undefined);
      onChange(root);
    },
    [onChange]
  );

  // The newest project is what the page shows until the user picks another; the
  // backend already puts the most recently opened first.
  useEffect(() => {
    if (value || !recents || recents.length === 0) return;
    choose(recents[0].path);
  }, [choose, recents, value]);

  const options = useMemo(() => decorateProjects(recents ?? []), [recents]);
  const selected = useMemo<PickerOption | null>(() => {
    if (!value) return null;
    return (
      options.find((option) => option.path === value) ?? {
        path: value,
        name: nameFromPath(value),
        distinguisher: null,
      }
    );
  }, [options, value]);

  const hasList = recents !== null && recents.length > 0;

  return (
    <div className={cn("flex w-full min-w-0 items-center gap-2", className)}>
      <FolderGit2 className="text-muted-foreground size-4 shrink-0" />
      {recents === null && loading ? (
        <span role="status" className="text-muted-foreground min-w-0 text-xs">
          {t("projectPicker.loading")}
        </span>
      ) : recents === null && failed ? (
        <span role="alert" className="text-foreground flex min-w-0 items-center gap-1.5 text-xs">
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{t("projectPicker.loadFailed")}</span>
        </span>
      ) : !hasList ? (
        <span className="text-muted-foreground min-w-0 text-xs">{t("projectPicker.empty")}</span>
      ) : (
        <Select value={value} onValueChange={choose}>
          <SelectTrigger
            size="sm"
            className="max-w-72 min-w-0 flex-1"
            aria-label={
              selected ? `${t("projectPicker.label")}: ${selected.path}` : t("projectPicker.label")
            }
            title={selected?.path}
          >
            <SelectValue placeholder={t("projectPicker.placeholder")} className="min-w-0 flex-1">
              {selected ? (
                <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                  <span className="truncate text-sm font-medium">{selected.name}</span>
                  {selected.distinguisher ? (
                    <span className="text-muted-foreground truncate font-mono text-xs">
                      {selected.distinguisher}
                    </span>
                  ) : null}
                </span>
              ) : null}
            </SelectValue>
          </SelectTrigger>
          <SelectContent className="max-w-[min(32rem,var(--radix-select-content-available-width))]">
            <SelectGroup>
              {options.map((option) => (
                <SelectItem
                  key={option.path}
                  value={option.path}
                  textValue={`${option.name} — ${option.path}`}
                  className="py-1.5 [&>span:last-child]:min-w-0 [&>span:last-child]:flex-1"
                >
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex min-w-0 items-baseline gap-1.5">
                      <span className="truncate text-sm font-medium" title={option.name}>
                        {option.name}
                      </span>
                      {option.distinguisher ? (
                        <span className="text-muted-foreground shrink-0 font-mono text-xs">
                          {option.distinguisher}
                        </span>
                      ) : null}
                    </span>
                    <span
                      className="text-muted-foreground block truncate font-mono text-xs"
                      title={option.path}
                    >
                      {option.path}
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      )}
      {failed && recents !== null ? (
        <span role="alert" className="text-foreground flex min-w-0 items-center gap-1 text-xs">
          <AlertTriangle className="size-3 shrink-0" aria-hidden />
          <span className="truncate">{t("projectPicker.loadFailed")}</span>
        </span>
      ) : null}
      {failed ? (
        <Button variant="outline" size="sm" className="shrink-0" onClick={load} disabled={loading}>
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
          {t("projectPicker.retry")}
        </Button>
      ) : null}
      <Button variant="outline" size="sm" className="shrink-0" onClick={openProjectHome}>
        {t("projectPicker.manage")}
      </Button>
    </div>
  );
}
