import { create } from "zustand";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { FileSystem } from "codelet/workbench";
import {
  BACKUP_QUIESCE_EVENT,
  BACKUP_RESUME_EVENT,
  notesDelete,
  notesList,
  notesMkdir,
  notesWrite,
} from "@/commands";

/** How long an edit settles before it is written to disk. */
const DEBOUNCE_MS = 500;

export interface NotesSyncState {
  /** True while the last whole-tree pass failed and has not been caught up since. */
  failed: boolean;
  /** The failure message from the last failed pass; consecutive identical errors are merged. */
  detail: string;
  retrying: boolean;
  /** True after a failed pass succeeds; drives the polite recovery announcement. */
  recovered: boolean;
}

export const useNotesSyncStore = create<NotesSyncState>(() => ({
  failed: false,
  detail: "",
  retrying: false,
  recovered: false,
}));

export interface NotesSyncHandle {
  dispose(): void;
  retry(): void;
}

/** Reads every note from disk into the workbench's filesystem. */
export async function loadWorkspace(fs: FileSystem): Promise<void> {
  const tree = await notesList();
  for (const directory of tree.directories) {
    if (!fs.exists(directory)) fs.createDirectory(directory);
  }
  for (const file of tree.files) {
    fs.write(file.path, file.content);
  }
}

function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

/**
 * Keeps disk and the in-memory filesystem in step.
 *
 * The workbench writes through to `fs` on every keystroke, so the listener
 * debounces and then reconciles the whole tree: whatever the in-memory side
 * holds is what disk should hold. A whole-tree pass rather than a per-path one
 * because a directory rename fires one event for the two names and none for
 * the files that moved with it.
 *
 * A failed pass is exposed through `useNotesSyncStore` until a later whole pass
 * succeeds, so the page can keep a persistent warning with a retry action.
 */
export function startSync(fs: FileSystem): NotesSyncHandle {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  // A backup quiesces the notes store: the engine reads the notes folder, so
  // edits must be on disk before it starts and paused until it ends.
  let paused = false;
  let disposed = false;

  useNotesSyncStore.setState({ failed: false, detail: "", retrying: false, recovered: false });

  const reportFailure = (error: unknown) => {
    if (disposed) return;
    const detail = errorMessage(error);
    const current = useNotesSyncStore.getState();
    // Merge consecutive identical failures so repeated passes do not re-announce.
    if (current.failed && current.detail === detail && !current.retrying && !current.recovered)
      return;
    useNotesSyncStore.setState({ failed: true, detail, retrying: false, recovered: false });
  };

  const reconcile = async () => {
    if (disposed) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      await reconcileOnce(fs);
      if (disposed) return;
      const current = useNotesSyncStore.getState();
      if (current.failed) {
        useNotesSyncStore.setState({
          failed: false,
          detail: "",
          retrying: false,
          recovered: true,
        });
      } else if (current.retrying) {
        useNotesSyncStore.setState({ retrying: false });
      }
    } catch (error) {
      console.error("notes sync:", error);
      reportFailure(error);
    } finally {
      running = false;
      if (again && !disposed) {
        again = false;
        void reconcile();
      }
    }
  };

  const schedule = () => {
    if (paused || disposed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void reconcile();
    }, DEBOUNCE_MS);
  };

  const unsubscribe = fs.onDidChange(schedule);

  // Quiesce flushes what the in-memory tree holds and stops scheduling; resume
  // brings the store back and reconciles once more, since edits made while the
  // backup ran were not written on their own.
  const stopListeners: (() => void)[] = [];
  const track = (pending: Promise<UnlistenFn>) => {
    void pending.then((off) => {
      if (disposed) off();
      else stopListeners.push(off);
    });
  };
  track(
    listen(BACKUP_QUIESCE_EVENT, () => {
      paused = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      void reconcile();
    })
  );
  track(
    listen(BACKUP_RESUME_EVENT, () => {
      paused = false;
      void reconcile();
    })
  );

  const retry = () => {
    if (disposed || paused) return;
    const current = useNotesSyncStore.getState();
    if (!current.failed || current.retrying) return;
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    useNotesSyncStore.setState({ retrying: true });
    void reconcile();
  };

  return {
    dispose: () => {
      disposed = true;
      for (const off of stopListeners) off();
      unsubscribe();
      if (timer) clearTimeout(timer);
    },
    retry,
  };
}

async function reconcileOnce(fs: FileSystem) {
  const disk = await notesList();
  const diskFiles = new Map(disk.files.map((file) => [file.path, file.content]));
  const diskDirs = new Set(disk.directories);
  const memoryFiles = new Map(fs.files().map((path) => [path, fs.read(path)]));
  const memoryDirs = directoriesOf(fs);

  for (const [path, content] of memoryFiles) {
    if (diskFiles.get(path) !== content) await notesWrite(path, content);
  }
  for (const path of memoryDirs) {
    if (!diskDirs.has(path)) await notesMkdir(path);
  }

  // Files first, then directories — removing a directory on disk takes
  // everything under it, which would race a file still queued for deletion.
  for (const path of diskFiles.keys()) {
    if (!memoryFiles.has(path)) await notesDelete(path);
  }
  // Deepest first, so a parent is not removed before the children it holds.
  for (const path of [...diskDirs].sort().reverse()) {
    if (!memoryDirs.has(path)) await notesDelete(path);
  }
}

/** Every directory in the tree, as the leading-slash paths `notes_list` returns. */
function directoriesOf(fs: FileSystem): Set<string> {
  const dirs = new Set<string>();
  const visit = (path: string) => {
    for (const entry of fs.readDirectory(path)) {
      if (entry.type === "directory") {
        dirs.add(entry.path);
        visit(entry.path);
      }
    }
  };
  visit("/");
  return dirs;
}
