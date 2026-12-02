// Archive command service.
//
// Thin, one-to-one wrappers over the `archive-core` Rust commands. Argument
// keys are camelCase here; Tauri maps them onto the snake_case Rust parameters.
// This module is frozen: the component lanes use it as-is.
//
// Rejected calls throw the engine's `{ code, message, detail }` object; use
// `isArchiveError` / `archiveErrorCode` / `archiveErrorKey` from `./types` to
// branch on `code`.

import { invokeCommand } from "../../base";
import type {
  ArchiveCompressRequest,
  ArchiveExtractRequest,
  ArchiveIntegrationStatus,
  ArchiveLaunchRequest,
  ArchiveLogLine,
  ArchiveSettings,
  ArchiveTaskView,
  ArchiveToolStatus,
} from "./types";

export async function archiveToolStatus(): Promise<ArchiveToolStatus> {
  return await invokeCommand<Record<string, never>, ArchiveToolStatus>("archive_tool_status", {});
}

export async function archiveSettingsGet(): Promise<ArchiveSettings> {
  return await invokeCommand<Record<string, never>, ArchiveSettings>("archive_settings_get", {});
}

/** Returns the normalized settings the engine persisted. */
export async function archiveSettingsSet(settings: ArchiveSettings): Promise<ArchiveSettings> {
  return await invokeCommand<{ settings: ArchiveSettings }, ArchiveSettings>(
    "archive_settings_set",
    {
      settings,
    }
  );
}

export async function archiveTasksSnapshot(): Promise<ArchiveTaskView[]> {
  return await invokeCommand<Record<string, never>, ArchiveTaskView[]>(
    "archive_tasks_snapshot",
    {}
  );
}

export async function archiveTaskLogs(taskId: string): Promise<ArchiveLogLine[]> {
  return await invokeCommand<{ taskId: string }, ArchiveLogLine[]>("archive_task_logs", {
    taskId,
  });
}

export async function archiveEnqueueExtract(
  paths: string[],
  request: ArchiveExtractRequest
): Promise<ArchiveTaskView[]> {
  return await invokeCommand<
    { paths: string[]; request: ArchiveExtractRequest },
    ArchiveTaskView[]
  >("archive_enqueue_extract", { paths, request });
}

export async function archiveEnqueueCompress(
  paths: string[],
  request: ArchiveCompressRequest
): Promise<ArchiveTaskView> {
  return await invokeCommand<{ paths: string[]; request: ArchiveCompressRequest }, ArchiveTaskView>(
    "archive_enqueue_compress",
    { paths, request }
  );
}

export async function archiveTaskSetDestination(
  taskId: string,
  destination: string
): Promise<ArchiveTaskView> {
  return await invokeCommand<{ taskId: string; destination: string }, ArchiveTaskView>(
    "archive_task_set_destination",
    { taskId, destination }
  );
}

export async function archiveTaskSetPassword(taskId: string, password: string): Promise<void> {
  return await invokeCommand<{ taskId: string; password: string }, void>(
    "archive_task_set_password",
    { taskId, password }
  );
}

export async function archiveTaskStart(taskIds: string[]): Promise<void> {
  return await invokeCommand<{ taskIds: string[] }, void>("archive_task_start", { taskIds });
}

export async function archiveTaskCancel(taskId: string): Promise<void> {
  return await invokeCommand<{ taskId: string }, void>("archive_task_cancel", { taskId });
}

export async function archiveTaskRemove(taskId: string): Promise<void> {
  return await invokeCommand<{ taskId: string }, void>("archive_task_remove", { taskId });
}

export async function archiveTasksClear(finishedOnly: boolean): Promise<void> {
  return await invokeCommand<{ finishedOnly: boolean }, void>("archive_tasks_clear", {
    finishedOnly,
  });
}

export async function archiveIntegrationStatus(): Promise<ArchiveIntegrationStatus> {
  return await invokeCommand<Record<string, never>, ArchiveIntegrationStatus>(
    "archive_integration_status",
    {}
  );
}

export async function archiveIntegrationSet(enabled: boolean): Promise<ArchiveIntegrationStatus> {
  return await invokeCommand<{ enabled: boolean }, ArchiveIntegrationStatus>(
    "archive_integration_set",
    { enabled }
  );
}

/** Make WingHarness the default handler for every archive format. */
export async function archiveIntegrationAssociate(): Promise<ArchiveIntegrationStatus> {
  return await invokeCommand<Record<string, never>, ArchiveIntegrationStatus>(
    "archive_integration_associate",
    {}
  );
}

/** The launches that fired before the page subscribed; deduplicated by the hook. */
export async function archiveLaunchDrain(): Promise<ArchiveLaunchRequest[]> {
  return await invokeCommand<Record<string, never>, ArchiveLaunchRequest[]>(
    "archive_launch_drain",
    {}
  );
}
