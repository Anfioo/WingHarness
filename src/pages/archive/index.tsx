import { AppShell } from "@/components/app-shell";
import { ArchiveAddToolbar } from "@/components/archive/add-toolbar";
import { ArchiveCompressDialog } from "@/components/archive/compress-dialog";
import { ArchiveConsolePanel } from "@/components/archive/console-panel";
import { ArchiveDropZone } from "@/components/archive/drop-zone";
import { ArchiveSettingsPanel } from "@/components/archive/settings-panel";
import { ArchiveTaskList } from "@/components/archive/task-list";

/**
 * The archive page shell. The component lanes fill the stubs in; the layout is
 * the one A0 froze: toolbar, the drop zone around the task list and console,
 * then the settings sheet and the compression dialog.
 */
export default function ArchivePage() {
  return (
    <AppShell>
      <div className="flex h-full min-h-0 flex-col">
        <ArchiveAddToolbar />
        <ArchiveDropZone>
          <div className="flex min-h-0 flex-1 flex-col">
            <ArchiveTaskList />
            <ArchiveConsolePanel />
          </div>
        </ArchiveDropZone>
        <ArchiveSettingsPanel />
        <ArchiveCompressDialog />
      </div>
    </AppShell>
  );
}
