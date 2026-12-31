import { invokeCommand } from "../../base";

export interface DevToolsStatus {
  available: boolean;
  enabled: boolean;
}

/** Whether this build supports the WebView inspector and the System toggle is on. */
export function devtoolsStatus(): Promise<DevToolsStatus> {
  return invokeCommand("devtools_status", {});
}

/**
 * Opens the WebView inspector of the calling window.
 *
 * Dev-only: a build without the inspector answers with an error rather than
 * doing nothing, which is what the window context menu's item would surface.
 */
export function openDevtools(): Promise<void> {
  return invokeCommand("open_devtools", {});
}
