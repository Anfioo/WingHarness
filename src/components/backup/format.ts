// Display helpers shared by the backup window's three tabs: binary sizes,
// localized timestamps, path leaves and the save dialog's default names.

const BYTE_UNITS = ["B", "KiB", "MiB", "GiB", "TiB"] as const;

/** Bytes with two decimals from KiB up; plain bytes below that. */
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

/** An ISO timestamp in the language the window is currently using. */
export function formatDateTime(value: string, language: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(
    date
  );
}

/** The last segment of a Windows or POSIX path. */
export function fileName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

function dateStamp(now: Date): string {
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("");
}

/** The default file name offered by the save dialog for a full archive. */
export function defaultArchiveName(now: Date = new Date()): string {
  return `wingharness-backup-${dateStamp(now)}.whz`;
}

/** The default file name offered by the save dialog for a project archive. */
export function projectArchiveName(root: string, now: Date = new Date()): string {
  // Keep the project name recognisable while dropping characters Windows
  // refuses in a file name.
  const leaf = fileName(root) || "project";
  const name = [...leaf]
    .map((character) =>
      character.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(character) ? "-" : character
    )
    .join("");
  return `${name}-db-${dateStamp(now)}.whz`;
}
