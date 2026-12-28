import { useState, type ReactNode } from "react";
import { FolderGit2 } from "lucide-react";
import type { ProjectIcon } from "@/lib/git-core/types";
import { avatarHue } from "@/features/git/utils";
import { cn } from "@/lib/utils";

// Words that say nothing about which project this is, so they never supply a letter.
const FILLER_WORDS = new Set([
  "the",
  "a",
  "an",
  "of",
  "and",
  "js",
  "ts",
  "jsx",
  "tsx",
  "py",
  "rb",
  "rs",
  "io",
  "com",
  "org",
  "net",
  "dev",
  "git",
]);

function nameWords(name: string): string[] {
  const words = name
    .normalize("NFC")
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const meaningful = words.filter((word) => !FILLER_WORDS.has(word.toLowerCase()));
  return meaningful.length > 0 ? meaningful : words;
}

/** One or two letters standing in for a project with no detected icon. */
export function projectMonogram(name: string): string {
  const words = nameWords(name);
  if (words.length === 0) return "?";
  const graphemes = (word: string) => Array.from(word.toUpperCase());
  const first = graphemes(words[0]!);
  const lead = first[0] ?? "?";
  // Non-Latin scripts read best as a single glyph; the background color distinguishes projects.
  if (!/\p{Script=Latin}/u.test(lead)) return lead;
  if (words.length > 1) return lead + (graphemes(words[1]!)[0] ?? "");
  return lead + (first[1] ?? "");
}

export interface ProjectIconMarkProps {
  name: string;
  icon?: ProjectIcon | null;
  /** Folder is gone: show the muted placeholder instead of a monogram. */
  missing?: boolean;
  /** Glyph inside the missing-folder placeholder; defaults to a folder icon. */
  missingContent?: ReactNode;
  className?: string;
  iconClassName?: string;
  textClassName?: string;
}

/** The square tile in front of a repository name: detected image, monogram, or placeholder. */
export function ProjectIconMark({
  name,
  icon,
  missing = false,
  missingContent,
  className,
  iconClassName,
  textClassName = "text-[11px]",
}: ProjectIconMarkProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (icon && icon.src !== failedSrc) {
    return (
      <span
        className={cn(
          "bg-muted flex shrink-0 items-center justify-center overflow-hidden rounded-md",
          className
        )}
      >
        <img
          src={icon.src}
          alt=""
          draggable={false}
          className="size-full object-cover"
          onError={() => setFailedSrc(icon.src)}
        />
      </span>
    );
  }

  if (missing) {
    return (
      <span
        className={cn(
          "bg-muted text-muted-foreground flex shrink-0 items-center justify-center rounded-md",
          className
        )}
      >
        {missingContent ?? <FolderGit2 className={cn("size-4", iconClassName)} />}
      </span>
    );
  }

  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-md font-semibold tracking-tight text-white select-none",
        textClassName,
        className
      )}
      style={{ backgroundColor: `hsl(${avatarHue(name)} 45% 45%)` }}
    >
      {projectMonogram(name)}
    </span>
  );
}
