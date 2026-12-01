// Small display helpers shared by the create tab's components. They stay in
// this folder instead of a shared module because no other page needs them.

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

/** An ISO timestamp in the language the window is currently using. */
export function formatDateTime(value: string, language: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(
    date
  );
}

/** The default file name offered by the save dialog. */
export function defaultArchiveName(now: Date = new Date()): string {
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("");
  return `wingharness-backup-${stamp}.whz`;
}
