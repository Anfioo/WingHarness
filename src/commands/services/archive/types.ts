// DTOs and error discrimination for the archive page.
//
// Mirrors `archive-core/src/models.rs` and `archive-core/src/error.rs`. Every
// field is camelCase on the wire; enum values stay kebab-case.

export type ArchiveTaskKind = "extract" | "compress";

export type ArchiveTaskStatus = "pending" | "running" | "succeeded" | "failed" | "cancelled";

export type ArchiveLogLevel = "info" | "success" | "error";

export type ArchiveDoubleClickMode = "extract-sibling" | "extract-to" | "enqueue";

export type ArchiveToolSource = "configured" | "path" | "registry" | "common";

export type ArchiveLaunchAction =
  "open" | "compress-zip" | "compress7z" | "extract-here" | "enqueue-compress" | "enqueue-extract";

/** Stable error codes returned by every `archive_*` command. */
export type ArchiveErrorCode =
  | "tool-missing"
  | "tool-unavailable"
  | "invalid-input"
  | "not-found"
  | "busy"
  | "password-required"
  | "wrong-password"
  | "cancelled"
  | "io"
  | "internal";

export type ArchiveTaskView = {
  id: string;
  kind: ArchiveTaskKind;
  status: ArchiveTaskStatus;
  /** The file name only; never localized. */
  label: string;
  inputs: string[];
  destination: string;
  output: string | null;
  format: string | null;
  /** 0..=100. */
  progress: number;
  /** 0..=100 progress inside the current extraction layer. */
  currentProgress: number;
  /** The file the child is writing right now, when known. */
  currentFile: string | null;
  /** The nested layer reached. */
  depth: number;
  needsPassword: boolean;
  errorCode: ArchiveErrorCode | null;
  errorMessage: string | null;
  createdAtMs: number;
  startedAtMs: number | null;
  finishedAtMs: number | null;
};

export type ArchiveLogLine = {
  taskId: string;
  seq: number;
  level: ArchiveLogLevel;
  message: string;
  atMs: number;
};

export type ArchiveSettings = {
  version: number;
  /** `null` means "detect the local 7-Zip automatically". */
  toolPath: string | null;
  doubleClickMode: ArchiveDoubleClickMode;
  /** The prefilled destination for `extract-to`. */
  extractToDirectory: string | null;
  nestedExtraction: boolean;
  flattenSingleSubdir: boolean;
  /** 1..=4. */
  concurrency: number;
  /** 1..=9. */
  compressionLevel: number;
  /** `null` means one thread per CPU core. */
  threads: number | null;
  integrationEnabled: boolean;
  /** Open the destination folder once the task succeeds. */
  openAfterExtract: boolean;
  /** Keep the progress window open after the task finishes. */
  keepWindowOpen: boolean;
  /** Hide the progress window to the tray instead of minimizing it. */
  minimizeToTray: boolean;
  /** Start the 7-Zip child at a below-normal priority (Windows). */
  lowPriority: boolean;
  /** Recycle the source archive after a successful extraction. */
  deleteAfterExtract: boolean;
};

export type ArchiveToolStatus = {
  path: string | null;
  version: string | null;
  source: ArchiveToolSource | null;
  minimumOk: boolean;
};

export type ArchiveIntegrationStatus = {
  supported: boolean;
  enabled: boolean;
  error: string | null;
};

export type ArchiveCompressRequest = {
  /** One of `7z`, `zip`, `tar`, `gz`, `bz2`, `xz`. */
  format: string;
  output?: string | null;
  /** Only `7z` and `zip` accept a password; never persisted. */
  password?: string | null;
  level?: number | null;
  threads?: number | null;
};

export type ArchiveExtractTarget =
  { kind: "sibling" } | { kind: "in-place"; overwrite: boolean } | { kind: "custom"; path: string };

export type ArchiveExtractRequest = {
  target: ArchiveExtractTarget;
  /** Overrides the settings for this task. */
  nested?: boolean | null;
  flatten?: boolean | null;
};

/** A launch the page has not confirmed yet. */
export type ArchiveLaunchRequest = {
  requestId: string;
  action: ArchiveLaunchAction;
  paths: string[];
  taskIds: string[];
  promptDestination: boolean;
  /** True when the backend opened a progress window for this launch. */
  windowed: boolean;
};

/** Shape of a rejected `archive_*` command. */
export type ArchiveError = {
  code: ArchiveErrorCode;
  message: string;
  detail?: Record<string, unknown> | null;
};

const ARCHIVE_ERROR_CODES = new Set<string>([
  "tool-missing",
  "tool-unavailable",
  "invalid-input",
  "not-found",
  "busy",
  "password-required",
  "wrong-password",
  "cancelled",
  "io",
  "internal",
]);

/** Narrow a rejected command to the engine's error type. */
export function isArchiveError(value: unknown): value is ArchiveError {
  if (typeof value !== "object" || value === null) return false;
  const code = (value as { code?: unknown }).code;
  return typeof code === "string" && ARCHIVE_ERROR_CODES.has(code);
}

/** `code` of a rejected command, or `"unknown"` when it came from somewhere else. */
export function archiveErrorCode(error: unknown): ArchiveErrorCode | "unknown" {
  return isArchiveError(error) ? error.code : "unknown";
}

/** The i18n key (`archive.errors.*`) a rejected command should be shown as. */
export function archiveErrorKey(error: unknown): string {
  const code = archiveErrorCode(error);
  return `archive.errors.${code === "unknown" ? "internal" : code}`;
}
