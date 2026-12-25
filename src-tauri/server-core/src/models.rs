use serde::{Deserialize, Serialize};

/// How a profile authenticates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AuthKind {
    Password,
    PrivateKey,
}

/// Which password-like secret a keychain entry or a form field names.
///
/// The value is the vault's entry suffix and the v1 keychain entry suffix; the
/// private key has no form field of its own and only travels with a profile.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SecretKind {
    Password,
    Passphrase,
}

impl SecretKind {
    pub fn entry_suffix(self) -> &'static str {
        match self {
            SecretKind::Password => "password",
            SecretKind::Passphrase => "passphrase",
        }
    }
}

/// A saved server, as the frontend sees it.
///
/// Credentials are not part of this shape any more: they live in the credential
/// vault, and the `has_*` flags say which ones exist. `servers.json` therefore
/// carries no secret, and a list response can be logged and cached safely.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerProfile {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_kind: AuthKind,
    /// Whether the vault holds a private key for this profile.
    #[serde(default)]
    pub has_private_key: bool,
    /// Whether the vault holds a password for this profile.
    #[serde(default)]
    pub has_password: bool,
    /// Whether the vault holds a key passphrase for this profile.
    #[serde(default)]
    pub has_passphrase: bool,
    pub terminal_type: String,
    pub note: String,
    pub color: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub last_connected_at: Option<i64>,
}

/// The editable half of a profile: what the create/update form sends.
///
/// The three credential fields are write-only. `None` keeps what the vault
/// already holds, an empty string clears it, and a value replaces it; on create
/// they are new entries. `copy_secrets_from` duplicates another profile's
/// entries into the new one for the fields this input leaves `None`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerProfileInput {
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_kind: AuthKind,
    #[serde(default)]
    pub private_key: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub passphrase: Option<String>,
    /// Profile whose vault entries are copied on create.
    #[serde(default)]
    pub copy_secrets_from: Option<String>,
    pub terminal_type: Option<String>,
    pub note: Option<String>,
    pub color: Option<String>,
}

/// Which of two entries' names win when a transfer would collide.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConflictPolicy {
    Ask,
    Overwrite,
    Skip,
    Rename,
}

/// Persisted UI preferences shared by every window.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerPrefs {
    pub local_pane_path: Option<String>,
    pub show_hidden_local: bool,
    pub show_hidden_remote: bool,
    pub conflict_policy: ConflictPolicy,
    pub max_concurrent_transfers: u32,
}

impl Default for ServerPrefs {
    fn default() -> Self {
        Self {
            local_pane_path: None,
            show_hidden_local: false,
            show_hidden_remote: false,
            conflict_policy: ConflictPolicy::Ask,
            max_concurrent_transfers: 3,
        }
    }
}

/// What `server_profiles_list` returns: both halves of `servers.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerProfilesView {
    pub profiles: Vec<ServerProfile>,
    pub prefs: ServerPrefs,
}

/// A trusted host key for one profile.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostKeyRecord {
    pub fingerprint: String,
    pub algorithm: String,
    pub host: String,
    pub port: u16,
    pub trusted_at: i64,
}

/// Whether a directory entry is a file or a directory. Symlinks carry
/// `is_symlink` on top of the type they point at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryKind {
    File,
    Dir,
}

/// One row of a directory listing, local or remote.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpEntry {
    pub name: String,
    /// Absolute path; the panes keep it so a row can be acted on without
    /// re-joining the listing directory.
    pub path: String,
    pub kind: EntryKind,
    pub size: u64,
    /// `rwxr-xr-x` style permissions, when the backend can provide them.
    pub permissions: Option<String>,
    /// Seconds since the Unix epoch.
    pub modified_at: Option<i64>,
    pub is_symlink: bool,
}

/// One interactive shell on an SSH connection.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub session_id: String,
    pub profile_id: String,
    pub cols: u16,
    pub rows: u16,
    pub started_at: i64,
}

/// The result of `server_connect`.
///
/// `reused` is true when the SSH connection already existed and only a new
/// shell channel was opened on it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectOutcome {
    pub session_id: String,
    pub connection_id: String,
    pub reused: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TransferDirection {
    Upload,
    Download,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TransferState {
    Pending,
    Running,
    Paused,
    Done,
    Failed,
    Cancelled,
}

/// One transfer task, as the queue and the progress events see it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferSnapshot {
    pub transfer_id: String,
    pub profile_id: String,
    pub direction: TransferDirection,
    /// Absolute source path.
    pub source: String,
    /// Absolute destination path.
    pub target: String,
    pub transferred: u64,
    pub total: u64,
    pub bytes_per_sec: u64,
    pub state: TransferState,
    pub error: Option<String>,
}

/// CPU percentages of one sample. The first sample of a connection has no
/// previous counters to diff against, so every field is zero.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CpuMetrics {
    pub overall: f64,
    pub user: f64,
    pub system: f64,
    pub iowait: f64,
    pub steal: f64,
}

/// Memory in bytes; `percent` is `used / total * 100`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryMetrics {
    pub total: u64,
    pub used: u64,
    pub available: u64,
    pub swap_total: u64,
    pub swap_used: u64,
    pub percent: f64,
}

/// Root filesystem usage and per-second I/O of the whole disks.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskMetrics {
    pub total: u64,
    pub used: u64,
    pub percent: f64,
    pub inode_percent: f64,
    pub read_bytes_per_sec: f64,
    pub write_bytes_per_sec: f64,
}

/// Aggregate network throughput over every interface except loopback.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkMetrics {
    pub rx_bytes_per_sec: f64,
    pub tx_bytes_per_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadMetrics {
    pub one: f64,
    pub five: f64,
    pub fifteen: f64,
}

/// One metrics snapshot of a profile, taken once per second.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricsSample {
    /// Seconds since the Unix epoch.
    pub at: i64,
    /// Round-trip time of the metrics script, in milliseconds.
    pub latency_ms: f64,
    pub cpu: CpuMetrics,
    pub memory: MemoryMetrics,
    pub disk: DiskMetrics,
    pub network: NetworkMetrics,
    pub load: LoadMetrics,
    pub uptime_secs: u64,
    pub processes: u32,
    pub threads: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentPolicy {
    Full,
    Readonly,
    Approval,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTerminalPrefs {
    pub default_policy: AgentPolicy,
    /// Profile-specific defaults for new sessions only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_policies: Option<std::collections::BTreeMap<String, AgentPolicy>>,
    pub whitelist: Vec<String>,
    pub blacklist: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPendingApproval {
    pub request_id: String,
    pub command: String,
    pub requested_at: i64,
    pub expires_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentShellSession {
    pub session_id: String,
    pub profile_id: String,
    pub agent: String,
    pub name: String,
    pub title: String,
    pub seq: u32,
    pub policy: AgentPolicy,
    pub takeover: bool,
    pub pending_approval: Option<AgentPendingApproval>,
    pub started_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunResult {
    pub output: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub taken_over: bool,
    pub duration_ms: u64,
}

/// Result of `server_sftp_read_text`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpTextFile {
    pub content: String,
    /// Seconds since the Unix epoch, when the server reports it.
    pub modified_at: Option<i64>,
    pub size: u64,
}

/// One line of a before/after diff, matching git-core's `DiffLine` wire shape.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    /// `context`, `addition` or `deletion`.
    pub kind: String,
    pub old_line_no: Option<u32>,
    pub new_line_no: Option<u32>,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffHunk {
    pub header: String,
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<DiffLine>,
}

/// A before/after text diff, matching git-core's `FileDiff` wire shape so the
/// Git page's viewer can render an AI file change directly.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub path: String,
    pub old_path: Option<String>,
    /// `new`, `modified`, `deleted` or `renamed`.
    pub status: String,
    pub hunks: Vec<DiffHunk>,
    /// The same changes with the whole file as context, for a whole-file view.
    pub full_hunks: Vec<DiffHunk>,
    pub is_binary: bool,
    pub is_image: bool,
    pub old_image: Option<String>,
    pub new_image: Option<String>,
    pub additions: u32,
    pub deletions: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SftpChangeKind {
    Write,
    Edit,
    Delete,
    Rename,
    Mkdir,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FileChangeStatus {
    New,
    Modified,
    Deleted,
    Renamed,
}

impl FileChangeStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::New => "new",
            Self::Modified => "modified",
            Self::Deleted => "deleted",
            Self::Renamed => "renamed",
        }
    }
}

/// A proposed remote file change waiting for the user's decision.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpChange {
    pub request_id: String,
    pub profile_id: String,
    /// Target path; for a rename this is the destination.
    pub path: String,
    /// Source path for a rename.
    pub old_path: Option<String>,
    pub kind: SftpChangeKind,
    pub status: FileChangeStatus,
    /// Before/after text diff; `None` for renames, folders and mkdir.
    pub diff: Option<FileDiff>,
    pub requested_at: i64,
    pub expires_at: i64,
}

/// What an AI file edit reports back after it is applied.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpChangeOutcome {
    pub path: String,
    pub status: FileChangeStatus,
    pub additions: u32,
    pub deletions: u32,
}

/// Which side of the SSH connection listens for a port forward.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ForwardKind {
    /// `-L`: this machine listens and forwards to a target reachable from the server.
    Local,
    /// `-R`: the server listens and forwards to a target reachable from this machine.
    Remote,
}

/// Who owns a forward rule: the user or the server-scoped browser.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ForwardMode {
    Manual,
    Auto,
}

/// Runtime state of one forward rule.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ForwardStatus {
    Stopped,
    Running,
    Failed,
}

/// One port forward rule, as the frontend sees it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardRule {
    pub id: String,
    pub profile_id: String,
    pub kind: ForwardKind,
    pub mode: ForwardMode,
    /// The listening address: loopback locally for `Local`, the server-side
    /// bind address for `Remote`.
    pub bind_host: String,
    /// The requested listening port; `None` means automatic.
    pub bind_port: Option<u16>,
    /// The port actually bound while the rule is running.
    pub actual_bind_port: Option<u16>,
    /// The destination: reachable from the server for `Local`, from this
    /// machine for `Remote`.
    pub target_host: String,
    pub target_port: u16,
    /// The user's intent: enabled rules start when the connection is ready.
    pub enabled: bool,
    /// Whether the rule is written to `forwards.json`.
    pub persisted: bool,
    pub status: ForwardStatus,
    pub error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// The editable half of a manual forward rule.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardRuleInput {
    pub kind: ForwardKind,
    #[serde(default)]
    pub bind_host: Option<String>,
    #[serde(default)]
    pub bind_port: Option<u16>,
    #[serde(default)]
    pub target_host: Option<String>,
    pub target_port: u16,
    #[serde(default)]
    pub persist: Option<bool>,
}
