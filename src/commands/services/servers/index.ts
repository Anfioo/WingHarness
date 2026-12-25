// Server manager command service.
//
// Thin, one-to-one wrappers over the `server-core` Rust commands. The engine
// arguments are snake_case on the Rust side; Tauri maps the camelCase keys
// sent here onto them. This module is frozen: other lanes call it as-is.
//
// Rejected calls throw the engine's `{ code, message, detail }` object; use
// `isServerError` / `serverErrorCode` from `./types` to branch on `code`.

import { Channel } from "@tauri-apps/api/core";
import { invokeCommand } from "../../base";
import type {
  AgentTerminalMessage,
  AgentPolicy,
  AgentRunResult,
  AgentShellSession,
  AgentTerminalPrefs,
  ConflictPolicy,
  ConnectOutcome,
  ConnectionState,
  ForwardRule,
  ForwardRuleInput,
  HostKeyRecord,
  MetricsSample,
  SecretKind,
  ServerPrefs,
  ServerProfile,
  ServerProfileInput,
  ServerProfilesView,
  SessionInfo,
  SftpEntry,
  SftpTextFile,
  TransferDirection,
  TransferSnapshot,
} from "./types";

// Base64 helpers: terminal I/O crosses the boundary as base64 so arbitrary
// bytes survive the JSON IPC channel.

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

// Profiles.

export async function serverProfilesList(): Promise<ServerProfilesView> {
  return await invokeCommand<Record<string, never>, ServerProfilesView>("server_profiles_list", {});
}

export async function serverProfileCreate(input: ServerProfileInput): Promise<ServerProfile> {
  return await invokeCommand<{ input: ServerProfileInput }, ServerProfile>(
    "server_profile_create",
    { input }
  );
}

export async function serverProfileUpdate(
  id: string,
  input: ServerProfileInput
): Promise<ServerProfile> {
  return await invokeCommand<{ id: string; input: ServerProfileInput }, ServerProfile>(
    "server_profile_update",
    { id, input }
  );
}

/** Deletes the profile together with its host key and any legacy keychain entry. */
export async function serverProfileDelete(id: string): Promise<void> {
  return await invokeCommand<{ id: string }, void>("server_profile_delete", { id });
}

export async function serverProfileReorder(ids: string[]): Promise<void> {
  return await invokeCommand<{ ids: string[] }, void>("server_profile_reorder", { ids });
}

// Credentials. These write this profile's entries in the credential vault;
// `servers.json` keeps only the `has*` flags.

export async function serverSecretSet(
  profileId: string,
  kind: SecretKind,
  value: string
): Promise<void> {
  return await invokeCommand<{ profileId: string; kind: SecretKind; value: string }, void>(
    "server_secret_set",
    { profileId, kind, value }
  );
}

export async function serverSecretClear(profileId: string, kind: SecretKind): Promise<void> {
  return await invokeCommand<{ profileId: string; kind: SecretKind }, void>("server_secret_clear", {
    profileId,
    kind,
  });
}

// Host keys.

export async function serverHostKeyGet(profileId: string): Promise<HostKeyRecord | null> {
  return await invokeCommand<{ profileId: string }, HostKeyRecord | null>("server_host_key_get", {
    profileId,
  });
}

export async function serverHostKeyForget(profileId: string): Promise<void> {
  return await invokeCommand<{ profileId: string }, void>("server_host_key_forget", { profileId });
}

/** Only valid inside the `host-key-unknown` flow, after the user confirmed. */
export async function serverHostKeyTrustPending(
  profileId: string,
  fingerprint: string
): Promise<void> {
  return await invokeCommand<{ profileId: string; fingerprint: string }, void>(
    "server_host_key_trust_pending",
    { profileId, fingerprint }
  );
}

// Preferences.

export async function serverPrefsGet(): Promise<ServerPrefs> {
  return await invokeCommand<Record<string, never>, ServerPrefs>("server_prefs_get", {});
}

export async function serverPrefsSet(prefs: ServerPrefs): Promise<ServerPrefs> {
  return await invokeCommand<{ prefs: ServerPrefs }, ServerPrefs>("server_prefs_set", { prefs });
}

// SSH sessions.

export async function serverConnect(
  profileId: string,
  cols: number,
  rows: number,
  trustHostKey: boolean
): Promise<ConnectOutcome> {
  return await invokeCommand<
    { profileId: string; cols: number; rows: number; trustHostKey: boolean },
    ConnectOutcome
  >("server_connect", { profileId, cols, rows, trustHostKey });
}

export async function serverWrite(sessionId: string, data: Uint8Array): Promise<void> {
  return await invokeCommand<{ sessionId: string; data: string }, void>("server_write", {
    sessionId,
    data: bytesToBase64(data),
  });
}

export async function serverResize(sessionId: string, cols: number, rows: number): Promise<void> {
  return await invokeCommand<{ sessionId: string; cols: number; rows: number }, void>(
    "server_resize",
    { sessionId, cols, rows }
  );
}

/** Closes one shell channel; the connection stays up for other sessions. */
export async function serverDisconnect(sessionId: string): Promise<void> {
  return await invokeCommand<{ sessionId: string }, void>("server_disconnect", { sessionId });
}

/** Closes the profile's connection and its SFTP subsystem. */
export async function serverConnectionClose(profileId: string): Promise<void> {
  return await invokeCommand<{ profileId: string }, void>("server_connection_close", {
    profileId,
  });
}

export async function serverSessionsList(): Promise<SessionInfo[]> {
  return await invokeCommand<Record<string, never>, SessionInfo[]>("server_sessions_list", {});
}

export async function serverConnectionState(profileId: string): Promise<ConnectionState> {
  return await invokeCommand<{ profileId: string }, ConnectionState>("server_connection_state", {
    profileId,
  });
}

/** Buffered samples of one profile, oldest first. Empty when nothing is running. */
export async function serverMetricsHistory(profileId: string): Promise<MetricsSample[]> {
  return await invokeCommand<{ profileId: string }, MetricsSample[]>("server_metrics_history", {
    profileId,
  });
}

// Remote files.

export async function serverSftpHome(profileId: string): Promise<string> {
  return await invokeCommand<{ profileId: string }, string>("server_sftp_home", { profileId });
}

export async function serverSftpList(profileId: string, path: string): Promise<SftpEntry[]> {
  return await invokeCommand<{ profileId: string; path: string }, SftpEntry[]>("server_sftp_list", {
    profileId,
    path,
  });
}

export async function serverSftpStat(profileId: string, path: string): Promise<SftpEntry> {
  return await invokeCommand<{ profileId: string; path: string }, SftpEntry>("server_sftp_stat", {
    profileId,
    path,
  });
}

export async function serverSftpMkdir(profileId: string, path: string): Promise<void> {
  return await invokeCommand<{ profileId: string; path: string }, void>("server_sftp_mkdir", {
    profileId,
    path,
  });
}

export async function serverSftpRename(profileId: string, from: string, to: string): Promise<void> {
  return await invokeCommand<{ profileId: string; from: string; to: string }, void>(
    "server_sftp_rename",
    { profileId, from, to }
  );
}

/** `isDir` asks for a recursive delete; symlinks are removed, not followed. */
export async function serverSftpDelete(
  profileId: string,
  path: string,
  isDir: boolean
): Promise<void> {
  return await invokeCommand<{ profileId: string; path: string; isDir: boolean }, void>(
    "server_sftp_delete",
    { profileId, path, isDir }
  );
}

/** Reads up to 2 MB; larger files fail with `file-too-large`. */
export async function serverSftpReadText(profileId: string, path: string): Promise<SftpTextFile> {
  return await invokeCommand<{ profileId: string; path: string }, SftpTextFile>(
    "server_sftp_read_text",
    { profileId, path }
  );
}

/**
 * Raw bytes of one remote file for the read-only preview; reads up to 64 MB,
 * larger files fail with `file-too-large`. The backend answers with raw IPC,
 * so the result arrives as an `ArrayBuffer`.
 */
export async function serverSftpReadBytes(profileId: string, path: string): Promise<Uint8Array> {
  const bytes = await invokeCommand<{ profileId: string; path: string }, ArrayBuffer>(
    "server_sftp_read_bytes",
    { profileId, path }
  );
  return new Uint8Array(bytes);
}

/**
 * Writes up to 2 MB; larger content fails with `file-too-large`. When
 * `expectedMtime` / `expectedSize` are given and the remote file no longer
 * matches, nothing is written and `conflict-external-change` is returned.
 */
export async function serverSftpWriteText(
  profileId: string,
  path: string,
  content: string,
  expectedMtime: number | null = null,
  expectedSize: number | null = null
): Promise<void> {
  return await invokeCommand<
    {
      profileId: string;
      path: string;
      content: string;
      expectedMtime: number | null;
      expectedSize: number | null;
    },
    void
  >("server_sftp_write_text", { profileId, path, content, expectedMtime, expectedSize });
}

// Local files.

export async function serverLocalHome(): Promise<string> {
  return await invokeCommand<Record<string, never>, string>("server_local_home", {});
}

export async function serverLocalList(path: string, showHidden: boolean): Promise<SftpEntry[]> {
  return await invokeCommand<{ path: string; showHidden: boolean }, SftpEntry[]>(
    "server_local_list",
    { path, showHidden }
  );
}

export async function serverLocalMkdir(path: string): Promise<void> {
  return await invokeCommand<{ path: string }, void>("server_local_mkdir", { path });
}

export async function serverLocalRename(from: string, to: string): Promise<void> {
  return await invokeCommand<{ from: string; to: string }, void>("server_local_rename", {
    from,
    to,
  });
}

export async function serverLocalDelete(path: string, isDir: boolean): Promise<void> {
  return await invokeCommand<{ path: string; isDir: boolean }, void>("server_local_delete", {
    path,
    isDir,
  });
}

// Transfers.

/** Returns one transfer id per top-level source. */
export async function serverTransferStart(
  profileId: string,
  direction: TransferDirection,
  sources: string[],
  targetDir: string,
  conflictPolicy: ConflictPolicy
): Promise<string[]> {
  return await invokeCommand<
    {
      profileId: string;
      direction: TransferDirection;
      sources: string[];
      targetDir: string;
      conflictPolicy: ConflictPolicy;
    },
    string[]
  >("server_transfer_start", { profileId, direction, sources, targetDir, conflictPolicy });
}

export async function serverTransferPause(transferId: string): Promise<void> {
  return await invokeCommand<{ transferId: string }, void>("server_transfer_pause", {
    transferId,
  });
}

export async function serverTransferResume(transferId: string): Promise<void> {
  return await invokeCommand<{ transferId: string }, void>("server_transfer_resume", {
    transferId,
  });
}

export async function serverTransferCancel(transferId: string): Promise<void> {
  return await invokeCommand<{ transferId: string }, void>("server_transfer_cancel", {
    transferId,
  });
}

export async function serverTransferList(): Promise<TransferSnapshot[]> {
  return await invokeCommand<Record<string, never>, TransferSnapshot[]>("server_transfer_list", {});
}

export async function serverAgentShellOpen(
  profileId: string,
  agent: string,
  name: string,
  cols?: number,
  rows?: number
): Promise<AgentShellSession> {
  return await invokeCommand<
    { profileId: string; agent: string; name: string; cols?: number; rows?: number },
    AgentShellSession
  >("server_agent_shell_open", { profileId, agent, name, cols, rows });
}

export async function serverAgentShellRun(
  sessionId: string,
  command: string,
  timeoutMs?: number
): Promise<AgentRunResult> {
  return await invokeCommand<
    { sessionId: string; command: string; timeoutMs?: number },
    AgentRunResult
  >("server_agent_shell_run", { sessionId, command, timeoutMs });
}

export async function serverAgentShellInterrupt(sessionId: string): Promise<AgentShellSession> {
  return await invokeCommand<{ sessionId: string }, AgentShellSession>(
    "server_agent_shell_interrupt",
    { sessionId }
  );
}

export async function serverAgentShellClose(sessionId: string): Promise<void> {
  return await invokeCommand<{ sessionId: string }, void>("server_agent_shell_close", {
    sessionId,
  });
}

export async function serverAgentShellTakeover(
  sessionId: string,
  takeover: boolean
): Promise<AgentShellSession> {
  return await invokeCommand<{ sessionId: string; takeover: boolean }, AgentShellSession>(
    "server_agent_shell_takeover",
    { sessionId, takeover }
  );
}

export async function serverAgentShellSetPolicy(
  sessionId: string,
  policy: AgentPolicy
): Promise<AgentShellSession> {
  return await invokeCommand<{ sessionId: string; policy: AgentPolicy }, AgentShellSession>(
    "server_agent_shell_set_policy",
    { sessionId, policy }
  );
}

export async function serverAgentShellApprove(
  sessionId: string,
  requestId: string,
  allow: boolean
): Promise<void> {
  return await invokeCommand<{ sessionId: string; requestId: string; allow: boolean }, void>(
    "server_agent_shell_approve",
    { sessionId, requestId, allow }
  );
}

export function serverAgentShellSubscribe(
  receive: (message: AgentTerminalMessage) => void
): Promise<void> {
  const channel = new Channel<AgentTerminalMessage>();
  channel.onmessage = receive;
  return invokeCommand("server_agent_shell_subscribe", { channel });
}

export function serverAgentShellPresented(
  sessionId: string,
  displayId: string,
  visible: boolean
): Promise<void> {
  return invokeCommand("server_agent_shell_presented", { sessionId, displayId, visible });
}

/** Confirm the pending AI file-change card is rendered before it can be answered. */
export async function serverAgentChangePresented(
  requestId: string,
  visible: boolean
): Promise<void> {
  return await invokeCommand<{ requestId: string; visible: boolean }, void>(
    "server_agent_change_presented",
    { requestId, visible }
  );
}

export async function serverAgentChangeApprove(requestId: string, allow: boolean): Promise<void> {
  return await invokeCommand<{ requestId: string; allow: boolean }, void>(
    "server_agent_change_approve",
    { requestId, allow }
  );
}

export async function serverAgentShellList(): Promise<AgentShellSession[]> {
  return await invokeCommand<Record<string, never>, AgentShellSession[]>(
    "server_agent_shell_list",
    {}
  );
}

export async function serverAgentShellState(sessionId: string): Promise<AgentShellSession> {
  return await invokeCommand<{ sessionId: string }, AgentShellSession>("server_agent_shell_state", {
    sessionId,
  });
}

export async function serverAgentPrefsGet(): Promise<AgentTerminalPrefs> {
  return await invokeCommand<Record<string, never>, AgentTerminalPrefs>(
    "server_agent_prefs_get",
    {}
  );
}

export async function serverAgentPrefsSet(prefs: AgentTerminalPrefs): Promise<AgentTerminalPrefs> {
  return await invokeCommand<{ prefs: AgentTerminalPrefs }, AgentTerminalPrefs>(
    "server_agent_prefs_set",
    { prefs }
  );
}

// Port forwarding.

export async function serverForwardList(profileId: string): Promise<ForwardRule[]> {
  return await invokeCommand<{ profileId: string }, ForwardRule[]>("server_forward_list", {
    profileId,
  });
}

export async function serverForwardAdd(
  profileId: string,
  input: ForwardRuleInput
): Promise<ForwardRule> {
  return await invokeCommand<{ profileId: string; input: ForwardRuleInput }, ForwardRule>(
    "server_forward_add",
    { profileId, input }
  );
}

export async function serverForwardUpdate(
  ruleId: string,
  input: ForwardRuleInput
): Promise<ForwardRule> {
  return await invokeCommand<{ ruleId: string; input: ForwardRuleInput }, ForwardRule>(
    "server_forward_update",
    { ruleId, input }
  );
}

export async function serverForwardRemove(ruleId: string): Promise<void> {
  return await invokeCommand<{ ruleId: string }, void>("server_forward_remove", { ruleId });
}

export async function serverForwardStart(ruleId: string): Promise<ForwardRule> {
  return await invokeCommand<{ ruleId: string }, ForwardRule>("server_forward_start", { ruleId });
}

export async function serverForwardStop(ruleId: string): Promise<ForwardRule> {
  return await invokeCommand<{ ruleId: string }, ForwardRule>("server_forward_stop", { ruleId });
}

export async function serverForwardSetPersisted(
  ruleId: string,
  persisted: boolean
): Promise<ForwardRule> {
  return await invokeCommand<{ ruleId: string; persisted: boolean }, ForwardRule>(
    "server_forward_set_persisted",
    { ruleId, persisted }
  );
}

/** Finds or creates the browser's local rule for a target and returns it. */
export async function serverForwardEnsureAuto(
  profileId: string,
  targetHost: string,
  targetPort: number,
  owner: string
): Promise<ForwardRule> {
  return await invokeCommand<
    { profileId: string; targetHost: string; targetPort: number; owner: string },
    ForwardRule
  >("server_forward_ensure_auto", { profileId, targetHost, targetPort, owner });
}

/** Drops one browser tab's hold on an auto rule. */
export async function serverForwardReleaseAuto(ruleId: string, owner: string): Promise<void> {
  return await invokeCommand<{ ruleId: string; owner: string }, void>(
    "server_forward_release_auto",
    { ruleId, owner }
  );
}
