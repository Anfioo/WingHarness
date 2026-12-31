import { invoke } from "@tauri-apps/api/core";
import { error as logError } from "@tauri-apps/plugin-log";

export async function invokeCommand<TParams, TResult>(
  command: string,
  params: TParams
): Promise<TResult> {
  try {
    return await invoke<TResult>(command, params as Record<string, unknown>);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    console.error(`Command failed: ${command}`, cause);
    void logError(`command ${command} failed: ${message}`);
    throw cause;
  }
}
