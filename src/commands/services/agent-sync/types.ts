// DTOs and error discrimination for AI config sync.
//
// Mirrors `src-tauri/agent-sync-core/src/assets/mod.rs`. Every field is
// camelCase on the wire except the metadata `type` and the enum values, which
// keep their documented spellings (skill/mcp/agent, ready/pending/deleted/
// local_changes, normal/keep/force, major/minor/patch, new/changed/unchanged/
// conflict/removed, pending/imported/ignore).

export type AssetKind = "skill" | "mcp" | "agent";
export type AssetState = "ready" | "pending" | "deleted" | "local_changes";
export type ScanIndexStatus = "new" | "changed" | "unchanged" | "conflict" | "removed";
export type ScanDecision = "pending" | "imported" | "ignore";
export type UninstallMode = "normal" | "keep" | "force";
export type Bump = "major" | "minor" | "patch";

export type LargeFile = {
  path: string;
  sha256: string;
  size: number;
  url: string | null;
};

export type AssetMeta = {
  schema: number;
  /** Serialized as `type` by the backend. */
  type: AssetKind;
  id: string;
  name: string;
  description: string;
  remark: string;
  version: string;
  deleted: boolean;
  contentDigest: string | null;
  entry: string | null;
  /** The persisted publishable file index, sorted by relative path. */
  files: AssetFile[];
  exclude: string[];
  include: string[];
  createdAt: number;
  baseGlobalVersion: string | null;
  supportedAgents: string[];
  largeFiles: LargeFile[];
};

export type AssetFile = {
  relativePath: string;
  digest: string;
  size: number;
};

export type AssetTree = {
  kind: AssetKind;
  id: string;
  entry: string;
  files: AssetFile[];
  digest: string;
};

export type PublishSet = {
  files: string[];
  removed: string[];
  digest: string;
};

export type CheckFinding = {
  path: string;
  rule: string;
  message: string;
  blocked: boolean;
};

export type CheckReport = {
  blocked: CheckFinding[];
  warnings: CheckFinding[];
  ignored: string[];
  scanned: string[];
};

export type RepoStatus = {
  initialized: boolean;
  path: string;
  remote: string | null;
  branch: string;
  head: string | null;
  clean: boolean;
};

/** One project branch discovered by initialization. */
export type ProjectAdoption = {
  id: string;
  /** `adopted`, `created` or `skipped`. */
  action: string;
  /** Why the branch was skipped, or where its worktree lives. */
  message: string;
};

/** The result of initialization: the main store plus adopted project branches. */
export type InitOutcome = {
  repo: RepoStatus;
  projects: ProjectAdoption[];
};

export type ExcludedFile = {
  /** Asset-relative path, `/`-separated. */
  path: string;
  /** The built-in or user `exclude` pattern that matched. */
  rule: string;
  /** `builtin` or `exclude`. */
  layer: string;
};

export type ScanFileStatus = "added" | "modified" | "removed" | "unchanged";

export type ScanFileChange = {
  path: string;
  status: ScanFileStatus;
};

export type ScanIndexAsset = {
  kind: AssetKind;
  id: string;
  status: ScanIndexStatus;
  decision: ScanDecision;
  /** The normalized winning source agent. */
  winner: string;
  sources: GlobalSourceRef[];
  /** The repository asset's version, when it already exists. */
  existingVersion: string | null;
  /** The digest of the candidate's publishable file set. */
  candidateDigest: string;
  files: AssetFile[];
  changes: ScanFileChange[];
  excluded: ExcludedFile[];
  conflicts: string[];
};

export type ScanIndex = {
  schema: number;
  scannedAt: number;
  assets: ScanIndexAsset[];
  skipped: string[];
  conflicts: string[];
};

export type ScanImportOutcome = {
  kind: AssetKind;
  id: string;
  version: string;
  files: number;
};

export type InstalledSelection = {
  skills: string[];
  mcp: string[];
  agents: string[];
};

export type TrustEntry = {
  remote: string;
  commit: string;
  digest: string;
};

export type InstallFile = {
  path: string;
  tracked: string;
  digest: string;
  size: number;
  manifestKey: string;
};

export type InstalledTarget = {
  agent: string;
  scope: string;
  /** Empty for a global target; the project registry id otherwise. */
  projectId: string;
  path: string;
  form: string;
  entry: string | null;
  files: InstallFile[];
};

export type InstallMapEntry = {
  assetType: AssetKind;
  assetId: string;
  /** `global` (the main store) or `project`. */
  sourceScope: string;
  /** Empty for a global source; the source project registry id otherwise. */
  sourceProjectId: string;
  version: string;
  contentDigest: string;
  targets: InstalledTarget[];
};

export type ScheduleSettings = {
  enabled: boolean;
  intervalMinutes: number;
};

export type SyncRecord = {
  head: string | null;
  at: number;
  result: string;
  message: string | null;
};

export type GlobalSourceRef = {
  agent: string;
  scope: string;
  /** The source root; the full path is `root + relativePath`. */
  root: string;
  relativePath: string;
  priority: number;
};

export type GlobalSourceMapEntry = {
  assetType: AssetKind;
  assetId: string;
  sources: GlobalSourceRef[];
};

/** One entry of the machine-local project registry. */
export type ProjectRecord = {
  id: string;
  name: string;
  root: string;
  /** The project store branch; the id itself. */
  branch: string;
  /** The project store worktree directory, once it has been created. */
  worktreePath: string;
  updatedAt: number;
};

/** The status card of one project store (`repo-<projectId>`). */
export type ProjectStoreStatus = {
  projectId: string;
  path: string;
  initialized: boolean;
  branch: string;
  head: string | null;
  clean: boolean;
  /** Commits that have not reached `origin/<branch>` yet. */
  commitsAhead: number;
  remote: string | null;
};

/** One row of the project store's asset list. */
export type ProjectAssetSummary = {
  kind: AssetKind;
  id: string;
  name: string;
  version: string;
  /** The main-store version this fork was taken from. */
  baseGlobalVersion: string | null;
  state: AssetState;
  supportedAgents: string[];
};

/** The result of one fork (install-time or explicit re-fork). */
export type ForkOutcome = {
  kind: AssetKind;
  id: string;
  /** `created`, `updated`, `noop` or `skipped`. */
  action: string;
  version: string | null;
  pushed: boolean;
  message: string;
};

/**
 * The result of one project -> global merge (install-time or previewed by the
 * preflight). A merge is a release: the project moves one patch version ahead,
 * the main store receives the same version through a merge commit, and both
 * stores end on `targetVersion`.
 */
export type MergeOutcome = {
  kind: AssetKind;
  id: string;
  /** `created`, `updated`, `noop` or `skipped`. */
  action: string;
  /** The project version the merge started from. */
  sourceVersion: string | null;
  /** The version both stores carry after the merge. */
  targetVersion: string | null;
  message: string;
};

export type GlobalLocal = {
  schema: number;
  remote: string | null;
  repoPath: string;
  installed: InstalledSelection;
  installTargets: string[];
  installMap: InstallMapEntry[];
  sourceMap: GlobalSourceMapEntry[];
  projects: ProjectRecord[];
  trust: TrustEntry[];
  schedule: ScheduleSettings;
  lastSync: SyncRecord | null;
};

export type SourceRef = {
  agent: string;
  path: string;
  digest: string;
  priority: number;
};

export type SourceMapEntry = {
  assetType: AssetKind;
  assetId: string;
  sources: SourceRef[];
  contentDigest: string;
  baseGlobalVersion: string | null;
};

export type ProjectLocal = {
  schema: number;
  projectId: string;
  projectRoot: string;
  remote: string | null;
  branch: string;
  worktreePath: string;
  included: InstalledSelection;
  sourceMap: SourceMapEntry[];
  schedule: ScheduleSettings;
  promotedToGlobal: string[];
  lastSync: SyncRecord | null;
};

export type InstallScope = "global" | "project";

export type InstallSourceRequest = {
  scope: InstallScope;
  projectId?: string | null;
};

export type InstallTargetRequest = {
  scope: InstallScope;
  projectId?: string | null;
};

export type InstallRequest = {
  selection: InstalledSelection;
  /** Absent means the global store (the main store). */
  source?: InstallSourceRequest | null;
  /** Absent means the global scope. */
  target?: InstallTargetRequest | null;
  /** The single agent this install writes to. */
  agent: string;
  trust: TrustEntry | null;
};

export type UninstallRequest = {
  selection: InstalledSelection;
  mode: UninstallMode;
  /** When present, only that source's targets are removed. */
  source?: InstallSourceRequest | null;
};

export type PushOutcome = {
  pushed: boolean;
  ahead: number;
  message: string;
};

export type AssetChange = {
  kind: AssetKind;
  id: string;
  version: string;
  change: string;
};

export type WrittenFile = {
  path: string;
  digest: string;
  size: number;
  tracked: string;
};

export type AssetSummary = {
  kind: AssetKind;
  id: string;
  name: string;
  version: string;
  state: AssetState;
  description: string;
};

export type CommitSummary = {
  hash: string;
  message: string;
  at: number;
};

/** One node of the store repository's commit graph. */
export type GraphCommit = {
  hash: string;
  /** The seven-character abbreviation the history list shows. */
  shortHash: string;
  parents: string[];
  author: string;
  /** Unix seconds. */
  timestamp: number;
  /** `%D` decorations: `HEAD -> main`, `tag: v1.2.3`, `origin/main`, … */
  refs: string[];
  subject: string;
};

export type AssetDetail = {
  meta: AssetMeta;
  files: AssetFile[];
  recentCommits: CommitSummary[];
};

export type PublishRequest = {
  kind: AssetKind;
  id: string;
  subject: string | null;
  bump: Bump;
  allowSecrets: boolean;
};

export type PublishOutcome = {
  metaCommit: string;
  assetCommit: string | null;
  version: string;
  pushed: boolean;
  pending: boolean;
};

export type InstallWrite = {
  agent: string;
  scope: string;
  projectId: string;
  path: string;
  form: string;
  tracked: string;
  /** `create`, `update` or `noop`, computed against the current file. */
  action: "create" | "update" | "noop";
  assetType: AssetKind;
  assetId: string;
  manifestKey: string;
};

export type McpInstallWrite = {
  server: string;
  agent: string;
  scope: string;
  projectId: string;
  /** The shared agent config file. */
  path: string;
  /** `mcp-object` for this round. */
  form: string;
  /** `create`, `update` or `noop`. */
  action: string;
  /** Command/args or URL; never env values. */
  summary: string;
  /** The server carries env/bearer values: show the credential warning. */
  credentialWarning: boolean;
};

export type TargetAvailability = {
  assetType: AssetKind;
  assetId: string;
  agent: string;
  /** The asset's `meta.supportedAgents` includes this agent (empty = all). */
  inSupportedAgents: boolean;
  available: boolean;
  reason?: string | null;
};

export type InstallPlan = {
  writes: InstallWrite[];
  deletes: string[];
  warnings: string[];
  skipped: string[];
  mcpWrites: McpInstallWrite[];
  blocked: BlockedFile[];
  /** Reserved for future bundle/partial support; empty in this round. */
  partial: string[];
  targets: TargetAvailability[];
  /** The cross-store merge a project -> global install would run. */
  merge: MergeOutcome[];
};

export type SupportedAgentsOutcome = {
  agents: string[];
  version: string;
  committed: boolean;
  metaCommit: string | null;
  pushed: boolean;
};

export type InstallOutcome = {
  installed: InstallMapEntry[];
  warnings: string[];
  blocked: BlockedFile[];
  needsConfirm: boolean;
  trust: TrustEntry | null;
  /** The project -> global merges this install ran, one per selected asset. */
  merge: MergeOutcome[];
};

export type UninstallOutcome = {
  removed: string[];
  kept: string[];
  blocked: BlockedFile[];
  warnings: string[];
};

export type BlockedFile = {
  path: string;
  reason: string;
};

/** One branch a pull examined: the main store or a registered project store. */
export type BranchPullOutcome = {
  /** The branch name; the project id for a project store. */
  branch: string;
  /** `main` or `project`. */
  scope: string;
  /** `updated`, `up-to-date` or `skipped`. */
  status: string;
  /** The branch tip after the pull, when it could be read. */
  head: string | null;
  /** Why the branch was skipped, or a note about what happened. */
  message: string | null;
};

export type SyncOutcome = {
  pulled: boolean;
  head: string | null;
  needsConfirm: boolean;
  changed: AssetChange[];
  materialized: number;
  warnings: string[];
  /** The main store first, then each registered project store. */
  branches: BranchPullOutcome[];
};

export type ScheduleTick = {
  due: boolean;
  skippedReason: string | null;
};

export type InstalledTargetState = {
  assetType: AssetKind;
  assetId: string;
  agent: string;
  scope: string;
  projectId: string;
  path: string;
  form: string;
  /** `ok`, `modified` or `missing`. */
  status: string;
  detail?: string | null;
};

export type AgentSyncStatus = {
  repo: RepoStatus;
  global: GlobalLocal;
  assets: number;
  lastCheck: CheckReport | null;
  /** The ledger re-checked against this machine; read-only. */
  installStates: InstalledTargetState[];
};

/** `agent-sync:status` payload. */
export type AgentSyncStatusEvent = {
  phase: string;
  message?: string;
  percent?: number;
};

/** `agent-sync:publish` payload. */
export type AgentSyncPublishEvent = {
  kind: AssetKind;
  id: string;
  step: string;
  version?: string;
};

/** `agent-sync:sync` payload. */
export type AgentSyncSyncEvent = {
  step: string;
  pulled: boolean;
  materialized: number;
  message?: string;
};

export type AgentSyncErrorCode =
  | "repo-not-initialized"
  | "repo-schema-unsupported"
  | "asset-not-found"
  | "asset-pending"
  | "check-blocked"
  | "git-conflict"
  | "secret-detected"
  | "path-escape"
  | "invalid-input"
  | "trust-required"
  | "not-implemented"
  | "internal";

export type AgentSyncActionError = AgentSyncErrorCode | "unknown";

export type AgentSyncError = {
  code: AgentSyncErrorCode;
  message: string;
  detail?: string | null;
};

const ERROR_CODES: readonly AgentSyncErrorCode[] = [
  "repo-not-initialized",
  "repo-schema-unsupported",
  "asset-not-found",
  "asset-pending",
  "check-blocked",
  "git-conflict",
  "secret-detected",
  "path-escape",
  "invalid-input",
  "trust-required",
  "not-implemented",
  "internal",
];

/** Whether a rejected call carries an `AgentSyncError` payload. */
export function isAgentSyncError(error: unknown): error is AgentSyncError {
  if (typeof error !== "object" || error === null) return false;
  const value = error as { code?: unknown; message?: unknown };
  return (
    typeof value.code === "string" &&
    (ERROR_CODES as readonly string[]).includes(value.code) &&
    typeof value.message === "string"
  );
}

/** The i18n key for an error code, with `unknown` as the fallback. */
export function agentSyncErrorKey(code: AgentSyncActionError): string {
  return `agent-sync.error.${code}`;
}
