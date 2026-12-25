// DTOs and error discrimination for the server manager.
//
// Mirrors `server-core/src/models.rs` and `server-core/src/error.rs`. Every field
// is camelCase on the wire. Credentials live in the credential vault: a profile
// carries only `has*` flags, and the write-only input fields replace or clear
// the stored entries.

import type { FileDiff } from "@/lib/git-core";

/** Stable error codes returned by every `server_*` command. */
export type ServerErrorCode =
  | "host-key-unknown"
  | "host-key-mismatch"
  | "auth-failed"
  | "connect-timeout"
  | "not-connected"
  | "file-too-large"
  | "path-invalid"
  | "not-found"
  | "permission-denied"
  | "transfer-not-found"
  | "conflict-requires-choice"
  | "conflict-external-change"
  | "vault-locked"
  | "taken-over"
  | "policy-denied"
  | "approval-denied"
  | "approval-timeout"
  | "session-busy"
  | "invalid-input"
  | "not-implemented"
  | "internal";

/** Shape of a rejected `server_*` command. */
export type ServerError = {
  code: ServerErrorCode;
  message: string;
  detail: Record<string, unknown> | null;
};

const SERVER_ERROR_CODES = new Set<string>([
  "host-key-unknown",
  "host-key-mismatch",
  "auth-failed",
  "connect-timeout",
  "not-connected",
  "file-too-large",
  "path-invalid",
  "not-found",
  "permission-denied",
  "transfer-not-found",
  "conflict-requires-choice",
  "conflict-external-change",
  "vault-locked",
  "taken-over",
  "policy-denied",
  "approval-denied",
  "approval-timeout",
  "session-busy",
  "invalid-input",
  "not-implemented",
  "internal",
]);

/** Narrow a rejected command to the engine's error type. */
export function isServerError(value: unknown): value is ServerError {
  if (typeof value !== "object" || value === null) return false;
  const code = (value as { code?: unknown }).code;
  return typeof code === "string" && SERVER_ERROR_CODES.has(code);
}

/** `code` of a rejected command, or `null` when it came from somewhere else. */
export function serverErrorCode(value: unknown): ServerErrorCode | null {
  return isServerError(value) ? value.code : null;
}

export type AuthKind = "password" | "privateKey";

export type SecretKind = "password" | "passphrase";

export type ConflictPolicy = "ask" | "overwrite" | "skip" | "rename";

export type EntryKind = "file" | "dir";

export type TransferDirection = "upload" | "download";

export type TransferState = "pending" | "running" | "paused" | "done" | "failed" | "cancelled";

export type ConnectionState = "idle" | "connecting" | "ready" | "failed";

/** A saved server; credentials are not part of this shape. */
export type ServerProfile = {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authKind: AuthKind;
  /** Whether the vault holds a private key for this profile. */
  hasPrivateKey: boolean;
  /** Whether the vault holds a password for this profile. */
  hasPassword: boolean;
  /** Whether the vault holds a passphrase for this profile. */
  hasPassphrase: boolean;
  terminalType: string;
  note: string;
  color: string;
  createdAt: number;
  updatedAt: number;
  lastConnectedAt: number | null;
};

/** The editable half of a profile, as the create/update form sends it. */
export type ServerProfileInput = {
  name: string;
  host: string;
  port: number;
  username: string;
  authKind: AuthKind;
  /** Secret write fields; omitted or null keeps the stored value. */
  privateKey?: string | null;
  password?: string | null;
  passphrase?: string | null;
  /** Duplicate an existing profile's secrets in the backend. */
  copySecretsFrom?: string | null;
  terminalType?: string | null;
  note?: string | null;
  color?: string | null;
};

export type ServerPrefs = {
  localPanePath: string | null;
  showHiddenLocal: boolean;
  showHiddenRemote: boolean;
  conflictPolicy: ConflictPolicy;
  maxConcurrentTransfers: number;
};

export type ServerProfilesView = {
  profiles: ServerProfile[];
  prefs: ServerPrefs;
};

export type HostKeyRecord = {
  fingerprint: string;
  algorithm: string;
  host: string;
  port: number;
  trustedAt: number;
};

/** One row of a directory listing, local or remote. */
export type SftpEntry = {
  name: string;
  path: string;
  kind: EntryKind;
  size: number;
  permissions: string | null;
  modifiedAt: number | null;
  isSymlink: boolean;
};

/** A remote text file returned by `server_sftp_read_text`. */
export type SftpTextFile = {
  content: string;
  /** Seconds since the Unix epoch, when the server reports it. */
  modifiedAt: number | null;
  size: number;
};

export type SftpChangeKind = "write" | "edit" | "delete" | "rename" | "mkdir";
export type FileChangeStatus = "new" | "modified" | "deleted" | "renamed";

/** A proposed remote file change waiting for the user's decision. */
export type SftpChange = {
  requestId: string;
  profileId: string;
  /** Target path; for a rename this is the destination. */
  path: string;
  /** Source path for a rename. */
  oldPath: string | null;
  kind: SftpChangeKind;
  status: FileChangeStatus;
  /** Before/after diff; null for renames, folders and mkdir. */
  diff: FileDiff | null;
  requestedAt: number;
  expiresAt: number;
};

/** What an applied AI file edit reports back to the MCP client. */
export type SftpChangeOutcome = {
  path: string;
  status: FileChangeStatus;
  additions: number;
  deletions: number;
};

export type SessionInfo = {
  sessionId: string;
  profileId: string;
  cols: number;
  rows: number;
  startedAt: number;
};

export type ConnectOutcome = {
  sessionId: string;
  connectionId: string;
  reused: boolean;
};

export type TransferSnapshot = {
  transferId: string;
  profileId: string;
  direction: TransferDirection;
  source: string;
  target: string;
  transferred: number;
  total: number;
  bytesPerSec: number;
  state: TransferState;
  error: string | null;
};

/** Payload of `server:output`. `data` is base64 of the raw bytes. */
export type ServerOutputEvent = { sessionId: string; data: string };

/** Payload of `server:exit`. */
export type ServerExitEvent = { sessionId: string; reason: string | null };

/** Payload of `server:transfer-progress` (throttled to 100 ms). */
export type ServerTransferProgressEvent = {
  transferId: string;
  profileId: string;
  transferred: number;
  total: number;
  bytesPerSec: number;
  state: TransferState;
};

/** Payload of `server:transfer-done`. */
export type ServerTransferDoneEvent = {
  transferId: string;
  state: TransferState;
  error: string | null;
};

/** CPU percentages; the first sample of a connection reports zeros. */
export type CpuMetrics = {
  overall: number;
  user: number;
  system: number;
  iowait: number;
  steal: number;
};

/** Memory in bytes; `percent` is `used / total * 100`. */
export type MemoryMetrics = {
  total: number;
  used: number;
  available: number;
  swapTotal: number;
  swapUsed: number;
  percent: number;
};

/** Root filesystem usage and whole-disk I/O in bytes per second. */
export type DiskMetrics = {
  total: number;
  used: number;
  percent: number;
  inodePercent: number;
  readBytesPerSec: number;
  writeBytesPerSec: number;
};

/** Aggregate throughput over every interface except loopback, in bytes/s. */
export type NetworkMetrics = {
  rxBytesPerSec: number;
  txBytesPerSec: number;
};

export type LoadMetrics = {
  one: number;
  five: number;
  fifteen: number;
};

/** One metrics snapshot, taken once per second while connected. */
export type MetricsSample = {
  /** Seconds since the Unix epoch. */
  at: number;
  /** Round-trip time of the metrics script, in milliseconds. */
  latencyMs: number;
  cpu: CpuMetrics;
  memory: MemoryMetrics;
  disk: DiskMetrics;
  network: NetworkMetrics;
  load: LoadMetrics;
  uptimeSecs: number;
  processes: number;
  threads: number;
};

/** Payload of `server:metrics`. */
export type ServerMetricsEvent = { profileId: string; sample: MetricsSample };

export type AgentPolicy = "full" | "readonly" | "approval";
export type AgentTerminalPrefs = {
  defaultPolicy: AgentPolicy;
  profilePolicies?: Record<string, AgentPolicy>;
  whitelist: string[];
  blacklist: string[];
};
export type AgentPendingApproval = {
  requestId: string;
  command: string;
  requestedAt: number;
  expiresAt: number;
};
export type AgentShellSession = {
  sessionId: string;
  profileId: string;
  agent: string;
  name: string;
  title: string;
  seq: number;
  policy: AgentPolicy;
  takeover: boolean;
  pendingApproval: AgentPendingApproval | null;
  startedAt: number;
};
export type AgentRunResult = {
  output: string;
  exitCode: number | null;
  timedOut: boolean;
  takenOver: boolean;
  durationMs: number;
};
export type AgentSessionEvent = { action: "opened" | "closed"; session: AgentShellSession };
export type AgentTarget = { sessionId: string; displayId?: string };
export type AgentTerminalMessage =
  | { kind: "session"; payload: AgentSessionEvent }
  | { kind: "state"; payload: AgentShellSession }
  | { kind: "output"; payload: ServerOutputEvent }
  | { kind: "exit"; payload: ServerExitEvent }
  | { kind: "focus"; payload: Required<AgentTarget> & { profileId: string } }
  | { kind: "change"; payload: SftpChange }
  | { kind: "changeDone"; payload: { requestId: string } };

export type ForwardKind = "local" | "remote";
export type ForwardMode = "manual" | "auto";
export type ForwardStatus = "stopped" | "running" | "failed";

/** One port-forward rule, mirrored from `server-core`. */
export type ForwardRule = {
  id: string;
  profileId: string;
  kind: ForwardKind;
  mode: ForwardMode;
  /** Listening address: loopback locally for `local`, server-side for `remote`. */
  bindHost: string;
  /** Requested listening port; `null` means automatic. */
  bindPort: number | null;
  /** Port actually bound while the rule is running. */
  actualBindPort: number | null;
  /** Destination: from the server for `local`, from this machine for `remote`. */
  targetHost: string;
  targetPort: number;
  enabled: boolean;
  persisted: boolean;
  status: ForwardStatus;
  error: string | null;
  createdAt: number;
  updatedAt: number;
};

export type ForwardRuleInput = {
  kind: ForwardKind;
  bindHost?: string | null;
  bindPort?: number | null;
  targetHost?: string | null;
  targetPort: number;
  persist?: boolean | null;
};

/** Payload of `server:forwards-changed`. */
export type ServerForwardsEvent = { profileId: string };
