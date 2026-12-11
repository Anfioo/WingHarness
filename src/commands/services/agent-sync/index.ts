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
  ForkOutcome,
  GraphCommit,
  InitOutcome,
  InstallOutcome,
  InstallPlan,
  InstallRequest,
  ProjectAssetSummary,
  ProjectRecord,
  ProjectStoreStatus,
  PublishOutcome,
  PublishRequest,
  PushOutcome,
  ScanDecision,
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

/** The store repository's commit graph, newest first. Read-only. */
export function agentSyncHistory(limit?: number): Promise<GraphCommit[]> {
  return invokeCommand<{ limit: number | null }, GraphCommit[]>("agent_sync_history", {
    limit: limit ?? null,
  });
}

/** Initializes or clones the global repository and adopts its project branches. */
export function agentSyncInit(remote: string | null): Promise<InitOutcome> {
  return invokeCommand<{ remote: string | null }, InitOutcome>("agent_sync_init", { remote });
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

/** Binds a registered project to a folder without rebuilding its store. */
export function agentSyncProjectBind(id: string, root: string): Promise<ProjectRecord> {
  return invokeCommand<{ id: string; root: string }, ProjectRecord>("agent_sync_project_bind", {
    id,
    root,
  });
}

/** The project store's status card: path, branch, HEAD, cleanliness, ahead. */
export function agentSyncProjectStoreStatus(projectId: string): Promise<ProjectStoreStatus> {
  return invokeCommand<{ projectId: string }, ProjectStoreStatus>(
    "agent_sync_project_store_status",
    { projectId }
  );
}

/** The project store's asset list. */
export function agentSyncProjectAssets(projectId: string): Promise<ProjectAssetSummary[]> {
  return invokeCommand<{ projectId: string }, ProjectAssetSummary[]>("agent_sync_project_assets", {
    projectId,
  });
}

/** Re-forks one asset from the main store into the project store. */
export function agentSyncProjectFork(
  projectId: string,
  kind: AssetKind,
  id: string
): Promise<ForkOutcome> {
  return invokeCommand<{ projectId: string; kind: AssetKind; id: string }, ForkOutcome>(
    "agent_sync_project_fork",
    { projectId, kind, id }
  );
}

/** Publishes one asset from the project store to the project branch. */
export function agentSyncProjectPublish(
  projectId: string,
  request: PublishRequest
): Promise<PublishOutcome> {
  return invokeCommand<{ projectId: string; request: PublishRequest }, PublishOutcome>(
    "agent_sync_project_publish",
    { projectId, request }
  );
}

/** Scans one project's project-level directories into the project's index. */
export function agentSyncProjectScan(projectId: string): Promise<ScanIndex> {
  return invokeCommand<{ projectId: string }, ScanIndex>("agent_sync_project_scan", { projectId });
}

/** Reads the project scan index; `null` when this project has not scanned. */
export function agentSyncProjectScanIndex(projectId: string): Promise<ScanIndex | null> {
  return invokeCommand<{ projectId: string }, ScanIndex | null>("agent_sync_project_scan_index", {
    projectId,
  });
}

/** Marks one project candidate's decision; writes only the project index. */
export function agentSyncProjectScanDecision(
  projectId: string,
  kind: AssetKind,
  id: string,
  decision: ScanDecision
): Promise<ScanIndex> {
  return invokeCommand<
    { projectId: string; kind: AssetKind; id: string; decision: ScanDecision },
    ScanIndex
  >("agent_sync_project_scan_decision", { projectId, kind, id, decision });
}

/** Imports one project candidate into the project store working tree. */
export function agentSyncProjectScanImport(
  projectId: string,
  kind: AssetKind,
  id: string
): Promise<ScanImportOutcome> {
  return invokeCommand<{ projectId: string; kind: AssetKind; id: string }, ScanImportOutcome>(
    "agent_sync_project_scan_import",
    { projectId, kind, id }
  );
}

/** Loads one project asset's metadata, files and recent commits. */
export function agentSyncProjectAssetDetail(
  projectId: string,
  kind: AssetKind,
  id: string
): Promise<AssetDetail> {
  return invokeCommand<{ projectId: string; kind: AssetKind; id: string }, AssetDetail>(
    "agent_sync_project_asset_detail",
    { projectId, kind, id }
  );
}

/** Runs the pre-commit checker for one project asset without committing. */
export function agentSyncProjectCheck(
  projectId: string,
  request: PublishRequest
): Promise<CheckReport> {
  return invokeCommand<{ projectId: string; request: PublishRequest }, CheckReport>(
    "agent_sync_project_check",
    { projectId, request }
  );
}

/** Aborts an unpublished project metadata commit and clears its staging snapshot. */
export function agentSyncProjectAbort(
  projectId: string,
  kind: AssetKind,
  id: string
): Promise<void> {
  return invokeCommand<{ projectId: string; kind: AssetKind; id: string }, void>(
    "agent_sync_project_abort",
    { projectId, kind, id }
  );
}

/** Edits one project asset's supported agents as a metadata-only commit. */
export function agentSyncProjectSupportedAgentsSet(
  projectId: string,
  kind: AssetKind,
  id: string,
  agents: string[]
): Promise<SupportedAgentsOutcome> {
  return invokeCommand<
    { projectId: string; kind: AssetKind; id: string; agents: string[] },
    SupportedAgentsOutcome
  >("agent_sync_project_supported_agents_set", { projectId, kind, id, agents });
}

/** Retries a push for the project branch's local commits. */
export function agentSyncProjectPush(projectId: string): Promise<PushOutcome> {
  return invokeCommand<{ projectId: string }, PushOutcome>("agent_sync_project_push", {
    projectId,
  });
}

/** Reads one scanned candidate's file content from the global index. */
export function agentSyncScanCandidateContent(
  kind: AssetKind,
  id: string,
  relativePath: string
): Promise<string> {
  return invokeCommand<{ kind: AssetKind; id: string; relativePath: string }, string>(
    "agent_sync_scan_candidate_content",
    { kind, id, relativePath }
  );
}

/** Reads one project-scanned candidate's file content from the project index. */
export function agentSyncProjectScanCandidateContent(
  projectId: string,
  kind: AssetKind,
  id: string,
  relativePath: string
): Promise<string> {
  return invokeCommand<
    { projectId: string; kind: AssetKind; id: string; relativePath: string },
    string
  >("agent_sync_project_scan_candidate_content", { projectId, kind, id, relativePath });
}

/** The unified diff of one global candidate file against the main store. */
export function agentSyncScanCandidateDiff(
  kind: AssetKind,
  id: string,
  relativePath: string
): Promise<string> {
  return invokeCommand<{ kind: AssetKind; id: string; relativePath: string }, string>(
    "agent_sync_scan_candidate_diff",
    { kind, id, relativePath }
  );
}

/** The unified diff of one project candidate file against the project store. */
export function agentSyncProjectScanCandidateDiff(
  projectId: string,
  kind: AssetKind,
  id: string,
  relativePath: string
): Promise<string> {
  return invokeCommand<
    { projectId: string; kind: AssetKind; id: string; relativePath: string },
    string
  >("agent_sync_project_scan_candidate_diff", { projectId, kind, id, relativePath });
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
