// Display helpers for the project tab. They stay in this folder instead of
// importing the Back up tab's copy: the two tracks are implemented separately
// and must not depend on each other.

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** Bytes with two decimals from KB up; plain bytes below that. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";

  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 ? 0 : 2;
  return `${value.toFixed(digits)} ${BYTE_UNITS[unit]}`;
}

/** The last segment of a Windows or POSIX path. */
export function leafName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

/** The default file name offered by the save dialog for a project archive. */
export function projectArchiveName(root: string, now: Date = new Date()): string {
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("");
  // Keep the project name recognisable while dropping characters Windows
  // refuses in a file name.
  const leaf = leafName(root) || "project";
  const name = [...leaf]
    .map((character) =>
      character.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(character) ? "-" : character
    )
    .join("");
  return `${name}-db-${stamp}.whz`;
}
