// Window-local events. The backup window's cleanup menu and history list are
// separate components; a DOM event tells the list to re-read after a cleanup,
// without adding a backend event for a purely local refresh.

/** Fired after a cleanup run finished, so the history list can refresh. */
export const BACKUP_HISTORY_CHANGED_EVENT = "backup:history-changed";
