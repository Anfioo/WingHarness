// The archive page's task store.
//
// One module-level zustand store, one set of event subscriptions. The first
// component that mounts calls `useArchiveTasks()`, which snapshots the queue,
// subscribes to `archive:task`, `archive:log` and `archive:launch`, and drains
// the launches that fired before the page was mounted. Requests are
// deduplicated by `requestId`, so an event and a drain of the same request only
// run once.
//
// `error` holds an i18n key (`archive.errors.*`), not a sentence: the backend
// only sends an English `message`, and every visible string is translated by
// the page.

import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect } from "react";
import { create } from "zustand";
import {
  archiveEnqueueCompress,
  archiveEnqueueExtract,
  archiveErrorKey,
  archiveLaunchDrain,
  archiveSettingsGet,
  archiveSettingsSet,
  archiveTaskCancel,
  archiveTaskLogs,
  archiveTaskRemove,
  archiveTaskSetDestination,
  archiveTaskSetPassword,
  archiveTaskStart,
  archiveTasksClear,
  archiveTasksSnapshot,
  type ArchiveCompressRequest,
  type ArchiveExtractTarget,
  type ArchiveLaunchRequest,
  type ArchiveLogLine,
  type ArchiveTaskView,
} from "@/commands";
import { navigateApp } from "@/lib/router";

/** Keep each loaded console at the backend's own 500-line ring size. */
const MAX_LOG_LINES = 500;

export type ArchiveTaskStore = {
  tasks: ArchiveTaskView[];
  logs: Record<string, ArchiveLogLine[]>;
  logsLoading: Record<string, boolean>;
  logErrors: Record<string, string | null>;
  loading: boolean;
  error: string | null;
  selectedId: string | null;
  select(id: string | null): void;
  reload(): Promise<void>;
  loadLogs(id: string): Promise<void>;
  enqueueExtract(paths: string[], target: ArchiveExtractTarget): Promise<ArchiveTaskView[]>;
  enqueueCompress(paths: string[], request: ArchiveCompressRequest): Promise<ArchiveTaskView>;
  start(ids: string[]): Promise<void>;
  cancel(id: string): Promise<void>;
  cancelAll(): Promise<void>;
  remove(id: string): Promise<void>;
  clear(finishedOnly: boolean): Promise<void>;
  setDestination(id: string, destination: string): Promise<void>;
  chooseExtractDestination(id: string): Promise<void>;
  setPassword(id: string, password: string): Promise<void>;
};

function upsertTask(tasks: ArchiveTaskView[], task: ArchiveTaskView): ArchiveTaskView[] {
  const index = tasks.findIndex((candidate) => candidate.id === task.id);
  if (index === -1) return [...tasks, task];
  const next = tasks.slice();
  next[index] = task;
  return next;
}

export const useArchiveTaskStore = create<ArchiveTaskStore>((set, get) => ({
  tasks: [],
  logs: {},
  logsLoading: {},
  logErrors: {},
  loading: true,
  error: null,
  selectedId: null,

  select: (id) => set({ selectedId: id }),

  reload: async () => {
    set({ loading: true });
    try {
      const tasks = await archiveTasksSnapshot();
      set({ tasks, loading: false, error: null });
    } catch (error) {
      set({ loading: false, error: archiveErrorKey(error) });
    }
  },

  loadLogs: async (id) => {
    set((state) => ({
      logsLoading: { ...state.logsLoading, [id]: true },
      logErrors: { ...state.logErrors, [id]: null },
    }));
    try {
      const lines = await archiveTaskLogs(id);
      set((state) => ({
        logs: { ...state.logs, [id]: lines.slice(-MAX_LOG_LINES) },
        logsLoading: { ...state.logsLoading, [id]: false },
      }));
    } catch (error) {
      set((state) => ({
        logsLoading: { ...state.logsLoading, [id]: false },
        logErrors: { ...state.logErrors, [id]: archiveErrorKey(error) },
      }));
    }
  },

  enqueueExtract: async (paths, target) => {
    try {
      const added = await archiveEnqueueExtract(paths, { target });
      set((state) => ({
        tasks: added.reduce(upsertTask, state.tasks),
        error: null,
      }));
      return added;
    } catch (error) {
      set({ error: archiveErrorKey(error) });
      throw error;
    }
  },

  enqueueCompress: async (paths, request) => {
    try {
      const added = await archiveEnqueueCompress(paths, request);
      set((state) => ({ tasks: upsertTask(state.tasks, added), error: null }));
      return added;
    } catch (error) {
      set({ error: archiveErrorKey(error) });
      throw error;
    }
  },

  start: async (ids) => {
    try {
      await archiveTaskStart(ids);
      set({ error: null });
    } catch (error) {
      set({ error: archiveErrorKey(error) });
    }
  },

  cancel: async (id) => {
    try {
      await archiveTaskCancel(id);
      set({ error: null });
    } catch (error) {
      set({ error: archiveErrorKey(error) });
    }
  },

  cancelAll: async () => {
    const running = get().tasks.filter((task) => task.status === "running");
    for (const task of running) {
      try {
        await archiveTaskCancel(task.id);
      } catch (error) {
        set({ error: archiveErrorKey(error) });
        return;
      }
    }
    set({ error: null });
  },

  remove: async (id) => {
    try {
      await archiveTaskRemove(id);
      set((state) => {
        const logs = { ...state.logs };
        delete logs[id];
        const logsLoading = { ...state.logsLoading };
        delete logsLoading[id];
        const logErrors = { ...state.logErrors };
        delete logErrors[id];
        return {
          tasks: state.tasks.filter((task) => task.id !== id),
          logs,
          logsLoading,
          logErrors,
          selectedId: state.selectedId === id ? null : state.selectedId,
          error: null,
        };
      });
    } catch (error) {
      set({ error: archiveErrorKey(error) });
    }
  },

  clear: async (finishedOnly) => {
    try {
      await archiveTasksClear(finishedOnly);
      await get().reload();
    } catch (error) {
      set({ error: archiveErrorKey(error) });
    }
  },

  setDestination: async (id, destination) => {
    const task = await archiveTaskSetDestination(id, destination);
    set((state) => ({ tasks: upsertTask(state.tasks, task), error: null }));
  },

  chooseExtractDestination: async (id) => {
    const task = get().tasks.find((candidate) => candidate.id === id);
    if (!task) return;
    let chosen: string | null = null;
    try {
      const picked = await open({ directory: true, defaultPath: task.destination });
      chosen = typeof picked === "string" ? picked : null;
    } catch (error) {
      set({ error: archiveErrorKey(error) });
      return;
    }
    if (!chosen) return;
    try {
      await get().setDestination(id, chosen);
    } catch (error) {
      set({ error: archiveErrorKey(error) });
    }
  },

  setPassword: async (id, password) => {
    try {
      await archiveTaskSetPassword(id, password);
      await archiveTaskStart([id]);
      set({ error: null });
    } catch (error) {
      set({ error: archiveErrorKey(error) });
    }
  },
}));

const processedRequests = new Set<string>();
let subscriptionStarted = false;

/**
 * The `extract-to` launch flow: prompt for a folder, remember it as the new
 * default, then start the task. Cancelling the picker leaves the task queued.
 */
async function promptLaunchDestination(taskId: string): Promise<void> {
  const store = useArchiveTaskStore.getState();
  const task = store.tasks.find((candidate) => candidate.id === taskId);
  if (!task) return;

  let chosen: string | null = null;
  try {
    const picked = await open({ directory: true, defaultPath: task.destination });
    chosen = typeof picked === "string" ? picked : null;
  } catch (error) {
    useArchiveTaskStore.setState({ error: archiveErrorKey(error) });
    return;
  }
  if (!chosen) return;

  try {
    await store.setDestination(taskId, chosen);
    const settings = await archiveSettingsGet();
    await archiveSettingsSet({ ...settings, extractToDirectory: chosen });
    await store.start([taskId]);
  } catch (error) {
    useArchiveTaskStore.setState({ error: archiveErrorKey(error) });
  }
}

async function handleLaunch(request: ArchiveLaunchRequest): Promise<void> {
  if (processedRequests.has(request.requestId)) return;
  processedRequests.add(request.requestId);

  // A windowed open belongs to its own progress window: the page only refreshes
  // its snapshot and must not ask for the destination a second time.
  if (request.action === "open" && request.windowed) {
    await useArchiveTaskStore.getState().reload();
    return;
  }

  navigateApp("/archive");
  await useArchiveTaskStore.getState().reload();

  if (request.promptDestination && request.taskIds.length > 0) {
    await promptLaunchDestination(request.taskIds[0]);
  }
}

function ensureStarted(): void {
  if (subscriptionStarted) return;
  subscriptionStarted = true;

  void (async () => {
    try {
      await listen<ArchiveTaskView>("archive:task", ({ payload }) => {
        useArchiveTaskStore.setState((state) => ({ tasks: upsertTask(state.tasks, payload) }));
      });
      await listen<ArchiveLogLine>("archive:log", ({ payload }) => {
        useArchiveTaskStore.setState((state) => {
          const lines = [...(state.logs[payload.taskId] ?? []), payload].slice(-MAX_LOG_LINES);
          return { logs: { ...state.logs, [payload.taskId]: lines } };
        });
      });
      await listen<ArchiveLaunchRequest>("archive:launch", ({ payload }) => {
        void handleLaunch(payload);
      });
    } catch (error) {
      // A failed subscription must not disable the page forever; a later mount
      // retries.
      subscriptionStarted = false;
      useArchiveTaskStore.setState({ error: archiveErrorKey(error) });
      return;
    }

    await useArchiveTaskStore.getState().reload();
    try {
      const pending = await archiveLaunchDrain();
      for (const request of pending) {
        await handleLaunch(request);
      }
    } catch (error) {
      useArchiveTaskStore.setState({ error: archiveErrorKey(error) });
    }
  })();
}

/**
 * The task store, with the module's snapshot and subscriptions started on the
 * first mount.
 */
export function useArchiveTasks(): ArchiveTaskStore {
  useEffect(() => {
    ensureStarted();
  }, []);
  return useArchiveTaskStore();
}
