import { invokeCommand } from "../../base";

export interface AppLogEntry {
  id: number;
  timestamp: string;
  tsMs: number;
  level: string;
  /** `backend` for Rust records, `frontend` for webview errors. */
  source: string;
  target: string;
  message: string;
  file: string | null;
  line: number | null;
  thread: string | null;
}

export interface AppLogQuery {
  levels?: string[];
  sources?: string[];
  dateFrom?: string;
  dateTo?: string;
  target?: string;
  keyword?: string;
  order?: "desc" | "asc";
  limit?: number;
  offset?: number;
}

export interface AppLogPage {
  entries: AppLogEntry[];
  total: number;
}

export interface AppLogLevelCount {
  name: string;
  count: number;
}

export interface AppLogStats {
  total: number;
  byLevel: AppLogLevelCount[];
  bySource: AppLogLevelCount[];
  oldestMs: number | null;
  newestMs: number | null;
}

export function logQuery(query: AppLogQuery): Promise<AppLogPage> {
  return invokeCommand("log_query", { query });
}

export function logStats(): Promise<AppLogStats> {
  return invokeCommand("log_stats", {});
}

export function logClear(): Promise<void> {
  return invokeCommand("log_clear", {});
}
