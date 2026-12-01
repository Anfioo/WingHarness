import { invokeCommand } from "../../base";

/** Memory in use by the app and its child processes. */
export interface MemoryStatus {
  usedBytes: number;
  processCount: number;
}

/** What one cleanup measured and trimmed. */
export interface MemoryTrim {
  beforeBytes: number;
  afterBytes: number;
  trimmed: number;
  failed: number;
}

/** Reads the app's current memory use, across the whole process tree. */
export function memoryStatus(): Promise<MemoryStatus> {
  return invokeCommand("memory_status", {});
}

/** Empties the working set of the app and its child processes. */
export function memoryTrim(): Promise<MemoryTrim> {
  return invokeCommand("memory_trim", {});
}
