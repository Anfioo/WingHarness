// AI config sync command service.
//
// One wrapper per `agent_sync_*` command. Argument keys are camelCase here;
// Tauri maps them onto the snake_case Rust parameters. The DTOs live in
// `./types` and mirror the frozen `assets/mod.rs`.
//
// Rejected calls throw the command's `{ code, message, detail? }` object; use
// `isAgentSyncError` and `agentSyncErrorKey` to translate it.

import { invokeCommand } from "../../base";
import type {
  AgentSyncStatus,
  AssetDetail,
  AssetKind,
  AssetSummary,
  CheckReport,
  InstallOutcome,
  InstallPlan,
  InstallRequest,
  ProjectRecord,
  PublishOutcome,
  PublishRequest,
  PushOutcome,
  RepoStatus,
  ScanImportOutcome,
  ScanIndex,
  ScheduleSettings,
  SupportedAgentsOutcome,
  SyncOutcome,
  UninstallOutcome,
  UninstallRequest,
} from "./types";

/** The backend's progress event. */
export const AGENT_SYNC_STATUS_EVENT = "agent-sync:status";
/** The backend's publish-step event. */
export const AGENT_SYNC_PUBLISH_EVENT = "agent-sync:publish";
/** The backend's pull/materialize event. */
export const AGENT_SYNC_SYNC_EVENT = "agent-sync:sync";

/** Repository status, the local state and the last check report. */
export function agentSyncStatus(): Promise<AgentSyncStatus> {
  return invokeCommand<Record<string, never>, AgentSyncStatus>("agent_sync_status", {});
}

/** Initializes or clones the global repository. */
export function agentSyncInit(remote: string | null): Promise<RepoStatus> {
  return invokeCommand<{ remote: string | null }, RepoStatus>("agent_sync_init", { remote });
}

/** Scans this machine into the local index; the repository is not written. */
export function agentSyncScan(): Promise<ScanIndex> {
  return invokeCommand<Record<string, never>, ScanIndex>("agent_sync_scan", {});
}

/** Reads the index the last scan wrote; `null` when this machine has none. */
export function agentSyncScanIndex(): Promise<ScanIndex | null> {
  return invokeCommand<Record<string, never>, ScanIndex | null>("agent_sync_scan_index", {});
}

/** Writes one scanned candidate into the repository working tree. */
export function agentSyncScanImport(kind: AssetKind, id: string): Promise<ScanImportOutcome> {
  return invokeCommand<{ kind: AssetKind; id: string }, ScanImportOutcome>(
    "agent_sync_scan_import",
    { kind, id }
  );
}

/** Marks one indexed candidate as ignored; writes only the index. */
export function agentSyncScanIgnore(kind: AssetKind, id: string): Promise<ScanIndex> {
  return invokeCommand<{ kind: AssetKind; id: string }, ScanIndex>("agent_sync_scan_ignore", {
    kind,
    id,
  });
}

/** Lists the assets known to the repository. */
export function agentSyncAssets(): Promise<AssetSummary[]> {
  return invokeCommand<Record<string, never>, AssetSummary[]>("agent_sync_assets", {});
}

/** Loads one asset's metadata, files and recent commits. */
export function agentSyncAssetDetail(kind: AssetKind, id: string): Promise<AssetDetail> {
  return invokeCommand<{ kind: AssetKind; id: string }, AssetDetail>("agent_sync_asset_detail", {
    kind,
    id,
  });
}

/** Runs the pre-commit checker without committing anything. */
export function agentSyncCheck(request: PublishRequest): Promise<CheckReport> {
  return invokeCommand<{ request: PublishRequest }, CheckReport>("agent_sync_check", { request });
}

/** Publishes one asset: metadata commit, asset commit and push. */
export function agentSyncPublish(request: PublishRequest): Promise<PublishOutcome> {
  return invokeCommand<{ request: PublishRequest }, PublishOutcome>("agent_sync_publish", {
    request,
  });
}

/** Aborts an unpublished metadata commit and clears its staging snapshot. */
export function agentSyncAbort(kind: AssetKind, id: string): Promise<void> {
  return invokeCommand<{ kind: AssetKind; id: string }, void>("agent_sync_abort", { kind, id });
}

/** Retries a push for local commits that were not uploaded. */
export function agentSyncPush(): Promise<PushOutcome> {
  return invokeCommand<Record<string, never>, PushOutcome>("agent_sync_push", {});
}

/** Pulls the repository and follows confirmed changes into the targets. */
export function agentSyncPull(): Promise<SyncOutcome> {
  return invokeCommand<Record<string, never>, SyncOutcome>("agent_sync_pull", {});
}

/** Saves the global install-target agent set. */
export function agentSyncTargetsSet(targets: string[]): Promise<string[]> {
  return invokeCommand<{ targets: string[] }, string[]>("agent_sync_targets_set", { targets });
}

/** Installs the selected assets into the selected agents. */
export function agentSyncInstall(request: InstallRequest): Promise<InstallOutcome> {
  return invokeCommand<{ request: InstallRequest }, InstallOutcome>("agent_sync_install", {
    request,
  });
}

/** Side-effect-free preflight: writes, skipped targets, MCP and availability. */
export function agentSyncInstallPlan(request: InstallRequest): Promise<InstallPlan> {
  return invokeCommand<{ request: InstallRequest }, InstallPlan>("agent_sync_install_plan", {
    request,
  });
}

/** Creates or updates one project in the machine-local registry. */
export function agentSyncProjectSave(project: ProjectRecord): Promise<ProjectRecord> {
  return invokeCommand<{ project: ProjectRecord }, ProjectRecord>("agent_sync_project_save", {
    project,
  });
}

/** Removes one project from the registry; installed targets are untouched. */
export function agentSyncProjectRemove(id: string): Promise<void> {
  return invokeCommand<{ id: string }, void>("agent_sync_project_remove", { id });
}

/** Edits one asset's supported agents as a metadata-only commit. */
export function agentSyncSupportedAgentsSet(
  kind: AssetKind,
  id: string,
  agents: string[]
): Promise<SupportedAgentsOutcome> {
  return invokeCommand<{ kind: AssetKind; id: string; agents: string[] }, SupportedAgentsOutcome>(
    "agent_sync_supported_agents_set",
    { kind, id, agents }
  );
}

/** Uninstalls the selected assets with the requested mode. */
export function agentSyncUninstall(request: UninstallRequest): Promise<UninstallOutcome> {
  return invokeCommand<{ request: UninstallRequest }, UninstallOutcome>("agent_sync_uninstall", {
    request,
  });
}

/** Reads the saved schedule. */
export function agentSyncScheduleGet(): Promise<ScheduleSettings> {
  return invokeCommand<Record<string, never>, ScheduleSettings>("agent_sync_schedule_get", {});
}

/** Saves the schedule and returns the stored value. */
export function agentSyncScheduleSet(settings: ScheduleSettings): Promise<ScheduleSettings> {
  return invokeCommand<{ settings: ScheduleSettings }, ScheduleSettings>(
    "agent_sync_schedule_set",
    { settings }
  );
}

export { agentSyncErrorKey, isAgentSyncError } from "./types";
