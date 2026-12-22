import { Channel } from "@tauri-apps/api/core";
import type { DownloadStats } from "@/lib/runtime/install";
import { invokeCommand } from "../../base";

export type Browser = { name: string; path: string; family: "chrome" | "edge" | "firefox" };
export type Source = "github" | "cloudflare";
export type Status = {
  storeId: string | null;
  edgeStoreId: string | null;
  firefoxVersion: string | null;
  localVersion: string | null;
};

export const extensionBrowsers = () => invokeCommand<object, Browser[]>("extension_browsers", {});
export const extensionPickBrowser = () =>
  invokeCommand<object, Browser | null>("extension_pick_browser", {});
export const extensionLaunch = (path: string) =>
  invokeCommand<{ path: string }, void>("extension_launch", { path });
export const extensionStatus = () => invokeCommand<object, Status>("extension_status", {});
export const extensionCheck = (source: Source) =>
  invokeCommand<{ source: Source }, Status>("extension_check", { source });
export const extensionRemove = () => invokeCommand<object, Status>("extension_remove", {});

export function extensionDownload(source: Source, onProgress: (stats: DownloadStats) => void) {
  const progress = new Channel<DownloadStats>();
  progress.onmessage = onProgress;
  return invokeCommand<{ source: Source; progress: Channel<DownloadStats> }, Status>(
    "extension_download",
    { source, progress }
  );
}
