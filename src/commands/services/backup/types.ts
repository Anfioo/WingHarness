// Backup DTOs and error helpers.
//
// These mirror the Rust types in `src-tauri/backup-core/src/models.rs` and
// `error.rs` one-for-one, including the camelCase field names and the
// kebab-case enum strings. The interface is frozen by A0: W1–W3 fill in the
// pages and engine, not the shape.

export type BackupTier = "light" | "standard" | "full";

/** Whether an archive covers the app's data directory or one project. */
export type ArchiveScope = "app" | "project";

export type BackupScope =
  | "data-dir"
  | "default-dir"
  | "home"
  | "project"
  | "scoop"
  | "scoop-global"
  | "generated"
  | "system";

export type RestoreAction = "copy" | "merge" | "rebuild" | "reinstall" | "relogin" | "skip";

export type Sensitivity = "public" | "normal" | "private" | "secret";

export type ItemMode = "single" | "directory" | "files" | "sqlite";

export type Compression = "none" | "deflate";

export type SqliteSanitize = "none" | "moin-headers";

export type BackupTaskKind = "create" | "restore";

export type BackupTaskState = "idle" | "running" | "done" | "failed" | "cancelled";

export type BackupPhase =
  | "idle"
  | "plan"
  | "prepare"
  | "collect"
  | "write"
  | "finalize"
  | "read"
  | "preflight"
  | "apply"
  | "rewrite"
  | "report"
  | "cleanup";

export type CleanupWhat = "pre-restore" | "tmp" | "history" | "all";

export type BackupErrorCode =
  | "not-found"
  | "invalid-input"
  | "already-running"
  | "weak-password"
  | "confirmation-required"
  | "wrong-password"
  | "corrupt"
  | "unsupported-version"
  | "identifier-mismatch"
  | "app-too-new"
  | "too-large"
  | "unsafe-path"
  | "no-space"
  | "credential-in-standard"
  | "unsafe-sqlite-sidecar"
  | "busy"
  | "cancelled"
  | "not-implemented"
  | "io"
  | "internal";

/** The structured failure every backup command rejects with. */
export interface BackupError {
  code: BackupErrorCode;
  message: string;
  detail?: string | null;
}

const BACKUP_ERROR_CODES: ReadonlySet<string> = new Set<BackupErrorCode>([
  "not-found",
  "invalid-input",
  "already-running",
  "weak-password",
  "confirmation-required",
  "wrong-password",
  "corrupt",
  "unsupported-version",
  "identifier-mismatch",
  "app-too-new",
  "too-large",
  "unsafe-path",
  "no-space",
  "credential-in-standard",
  "unsafe-sqlite-sidecar",
  "busy",
  "cancelled",
  "not-implemented",
  "io",
  "internal",
]);

export function isBackupError(error: unknown): error is BackupError {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { code?: unknown; message?: unknown };
  return (
    typeof candidate.code === "string" &&
    BACKUP_ERROR_CODES.has(candidate.code) &&
    typeof candidate.message === "string"
  );
}

/** The i18n key for an error code (`backup.error.<code>`). */
export function backupErrorKey(code: BackupErrorCode | string): string {
  return `backup.error.${code}`;
}

export interface AppInfo {
  version: string;
  identifier: string;
  build: string;
}

export interface ItemFilters {
  include: string[];
  exclude: string[];
}

export interface SqliteFile {
  relativePath: string;
  sanitize: SqliteSanitize;
}

export interface PlanItem {
  id: string;
  group: string;
  scope: BackupScope;
  source: string | null;
  target: string | null;
  action: RestoreAction;
  sensitivity: Sensitivity;
  required: boolean;
  defaultSelected: boolean;
  selectable: boolean;
  size: number;
  fileCount: number;
  mode: ItemMode;
  note: string;
  warning: string | null;
  filters: ItemFilters | null;
  sqliteFiles: SqliteFile[];
}

export interface BackupWarning {
  code: string;
  itemId: string | null;
  detail: string | null;
}

export interface BackupPlan {
  tier: BackupTier;
  scope: ArchiveScope;
  projectRoot: string | null;
  items: PlanItem[];
  totalBytes: number;
  fileCount: number;
  warnings: BackupWarning[];
}

export interface HeaderInfo {
  formatVersion: number;
  kdfId: number;
  mCostKib: number;
  tCost: number;
  pCost: number;
  archiveSize: number;
}

export interface ManifestSource {
  dataDir: string;
  defaultDir: string;
  home: string;
  downloadsDir: string;
  scoopRoot: string | null;
  scoopGlobalRoot: string | null;
  codegDataDir: string;
  projectRoot: string | null;
}

export interface ManifestTotals {
  items: number;
  files: number;
  bytes: number;
}

export interface ManifestFile {
  path: string;
  size: number;
  sha256: string;
  compression: Compression;
  compressedSize: number;
  chunks: number;
  noncePrefix: string;
}

export interface ManifestItem {
  id: string;
  group: string;
  scope: BackupScope;
  source: string | null;
  target: string | null;
  restoreAction: RestoreAction;
  sensitivity: Sensitivity;
  required: boolean;
  replace: string | null;
  sha256: string | null;
  size: number;
  note: string;
  files: ManifestFile[];
}

export interface BackupManifest {
  format: number;
  app: AppInfo;
  createdAt: string;
  tier: BackupTier;
  scope: ArchiveScope;
  source: ManifestSource;
  totals: ManifestTotals;
  items: ManifestItem[];
}

export interface Progress {
  task: BackupTaskKind;
  phase: BackupPhase;
  itemId: string | null;
  current: number;
  total: number;
  bytesDone: number;
  bytesTotal: number;
}

export interface BackupTaskStatus {
  state: BackupTaskState;
  task: BackupTaskKind | null;
  phase: BackupPhase;
  itemId: string | null;
  current: number;
  total: number;
  bytesDone: number;
  bytesTotal: number;
  startedAt: number | null;
  error: BackupError | null;
}

export interface BackupHistoryEntry {
  id: string;
  path: string;
  createdAt: string;
  tier: BackupTier;
  scope: ArchiveScope;
  projectRoot: string | null;
  appVersion: string;
  itemCount: number;
  fileCount: number;
  bytes: number;
  status: string;
}

export interface BackupVerifyResult {
  header: HeaderInfo;
  encrypted: boolean;
  manifest: BackupManifest | null;
}

export interface BackupScheduleResult {
  pendingPath: string;
  restartRequired: boolean;
}

export interface BackupRestoreStatus {
  restoreMode: boolean;
  pendingPath: string | null;
  packagePath: string | null;
  canCancel: boolean;
}

export interface BackupPreflightItem {
  id: string;
  action: RestoreAction;
  reason: string;
  size: number;
  conflicts: string[];
  required: boolean;
  selectedByDefault: boolean;
}

export interface ExternalAction {
  id: string;
  restoreAction: RestoreAction;
  note: string;
  status: string;
  commands: string[];
}

export interface BackupPreflightReport {
  format: number;
  app: AppInfo;
  createdAt: string;
  tier: BackupTier;
  scope: ArchiveScope;
  items: BackupPreflightItem[];
  requiredBytes: number;
  freeBytes: number;
  warnings: BackupWarning[];
  external: ExternalAction[];
}

export interface RestoreReportItem {
  id: string;
  action: RestoreAction;
  target: string | null;
  files: number;
  bytes: number;
  backup: string | null;
}

export interface BackupRestoreReport {
  applied: RestoreReportItem[];
  skipped: string[];
  backups: string[];
  external: ExternalAction[];
  reportPath: string;
  uiSettingsRestored: boolean;
  notes: string[];
}

export interface BackupCleanupResult {
  deleted: string[];
  failed: string[];
}

// Command inputs. These are what the pages send; the backend adds the Scoop
// inventory and the path set itself.

export interface BackupPlanInput {
  tier: BackupTier;
  projectRoot?: string | null;
}

export interface BackupCreateInput {
  path: string;
  tier: BackupTier;
  selectedIds: string[];
  password: string;
  confirmSecrets: boolean;
  projectRoot?: string | null;
  uiSettings?: Record<string, string> | null;
}

export interface BackupVerifyInput {
  path: string;
  password?: string | null;
}

export interface BackupPreflightInput {
  path: string;
  password: string;
}

export interface BackupApplyInput {
  path: string;
  password: string;
  selectedIds: string[];
}

export interface BackupCleanupInput {
  what: CleanupWhat;
  historyId?: string | null;
}

// ---------------------------------------------------------------------------
// Backend events
// ---------------------------------------------------------------------------
// The backend emits these to every window. Create and apply wait for the
// command, but a page that remounts mid-task recovers from `backup_status`;
// these names are frozen so both backend and pages agree.

export const BACKUP_PROGRESS_EVENT = "backup:progress";
export const BACKUP_DONE_EVENT = "backup:done";
export const BACKUP_FAILED_EVENT = "backup:failed";
export const BACKUP_QUIESCE_EVENT = "backup:quiesce";
export const BACKUP_RESUME_EVENT = "backup:resume";

/** `backup:done` payload: exactly one of `entry` (create) and `report` (restore). */
export interface BackupDonePayload {
  task: BackupTaskKind;
  entry?: BackupHistoryEntry;
  report?: BackupRestoreReport;
}

/** `backup:failed` payload. */
export interface BackupFailedPayload {
  task: BackupTaskKind;
  code: BackupErrorCode;
  message: string;
  detail?: string | null;
}

/** `backup:quiesce` payload. */
export interface BackupQuiescePayload {
  reason: "create";
}
