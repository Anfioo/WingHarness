import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { cn } from "@/lib/utils.ts";
import { TitleBar } from "@/components/title-bar.tsx";
import { WindowFrame } from "@/components/window-frame.tsx";
import { AppearanceSection } from "./appearance-section.tsx";
import { ArchiveSection } from "./archive-section.tsx";
import { AutostartSection } from "./autostart-section.tsx";
import { ShortcutSection } from "./shortcut-section.tsx";
import { TerminalSection } from "./terminal-section.tsx";
import { PluginsSection } from "./plugins-section.tsx";
import { ProxySection } from "./proxy-section.tsx";
import { DataSection } from "./data-section.tsx";
import { FilePreviewSection } from "./file-preview-section.tsx";
import { EditorSection } from "./editor-section.tsx";
import { CcsAppConfigSection } from "./ccs-app-config-section.tsx";
import { MdEditorSection } from "./md-editor-section.tsx";
import { RuntimeSection } from "./runtime-section.tsx";
import { DownloadSection } from "./download-section.tsx";
import { CodegSection } from "./codeg-section.tsx";
import { OneMailSection } from "./one-mail-section.tsx";
import { TaskManagerSection } from "./task-manager-section.tsx";
import { SystemSection } from "./system-section.tsx";
import {
  Activity,
  Palette,
  Keyboard,
  SquareTerminal,
  Package,
  Database,
  Globe,
  ScanEye,
  SquarePen,
  FileText,
  FileArchive,
  Cpu,
  Download,
  Code2,
  Mail,
  Wrench,
  Rocket,
  SlidersHorizontal,
} from "lucide-react";
import { CcSwitchLogo } from "@/components/icons/cc-switch-logo";
import { useAppTranslation } from "@/hooks/use-app-translation.ts";
import { useSidebarScrollbar } from "@/hooks/use-sidebar-scrollbar";
import { DEV_BUILD } from "@/lib/dev-flag";
import {
  SETTINGS_SECTION_EVENT,
  type SettingsSectionPayload,
} from "@/lib/task-manager/settings-event";

type SettingSection =
  | "appearance"
  | "archive"
  | "autostart"
  | "shortcut"
  | "terminal"
  | "plugins"
  | "proxy"
  | "data"
  | "filePreview"
  | "editor"
  | "mdEditor"
  | "ccs"
  | "runtime"
  | "download"
  | "oneMail"
  | "taskManager"
  | "codeg"
  | "codegDev"
  | "system";

const SECTION_IDS: readonly SettingSection[] = [
  "appearance",
  "archive",
  "autostart",
  "shortcut",
  "terminal",
  "plugins",
  "proxy",
  "data",
  "filePreview",
  "editor",
  "mdEditor",
  "ccs",
  "runtime",
  "download",
  "oneMail",
  "taskManager",
  "codeg",
  "codegDev",
  "system",
];

function isSettingSection(value: string | null): value is SettingSection {
  return value !== null && (SECTION_IDS as readonly string[]).includes(value);
}

/** The dev-only partition exists only in a development build. */
function isVisibleSection(value: string | null): value is SettingSection {
  return isSettingSection(value) && (DEV_BUILD || value !== "codegDev");
}

/** The section named by `?section=`, so a deep link lands on the right pane. */
function initialSection(): SettingSection {
  const section = new URLSearchParams(window.location.search).get("section");
  return isVisibleSection(section) ? section : "appearance";
}

export default function SettingsPage() {
  const [activeSection, setActiveSection] = useState<SettingSection>(initialSection);
  const { t } = useAppTranslation();
  const sidebarScrollbar = useSidebarScrollbar();
  const navRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const focusOnSwitch = useRef(false);

  // An already-open settings window is told to switch via this event rather
  // than reloading with a new URL.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<SettingsSectionPayload>(SETTINGS_SECTION_EVENT, (event) => {
      if (!isVisibleSection(event.payload.section)) return;
      focusOnSwitch.current = true;
      setActiveSection(event.payload.section);
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // A section switch resets only the content pane's own scroll and keeps the
  // active entry visible in the navigation column. A switch from outside also
  // moves focus to the content so the new heading is announced, while a click
  // leaves focus on the button that was pressed.
  useEffect(() => {
    const pane = scrollRef.current;
    if (pane) {
      pane.scrollTop = 0;
      pane.scrollLeft = 0;
    }
    navRef.current
      ?.querySelector<HTMLElement>('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest" });
    if (focusOnSwitch.current) {
      focusOnSwitch.current = false;
      pane?.focus({ preventScroll: true });
    }
  }, [activeSection]);

  const menuItems = [
    {
      id: "appearance" as SettingSection,
      label: t("settings.appearance.title"),
      icon: Palette,
    },
    {
      id: "archive" as SettingSection,
      label: t("archive.settings.title"),
      icon: FileArchive,
    },
    {
      id: "autostart" as SettingSection,
      label: t("autostart.menuLabel"),
      icon: Rocket,
    },
    {
      id: "shortcut" as SettingSection,
      label: t("settings.shortcut.title"),
      icon: Keyboard,
    },
    {
      id: "terminal" as SettingSection,
      label: t("settings.terminal.title"),
      icon: SquareTerminal,
    },
    {
      id: "plugins" as SettingSection,
      label: t("plugins.title"),
      icon: Package,
    },
    {
      id: "proxy" as SettingSection,
      label: t("settings.proxy.title"),
      icon: Globe,
    },
    {
      id: "download" as SettingSection,
      label: t("settings.download.title"),
      icon: Download,
    },
    {
      id: "oneMail" as SettingSection,
      label: t("oneMail.settings.title"),
      icon: Mail,
    },
    {
      id: "data" as SettingSection,
      label: t("data.title"),
      icon: Database,
    },
    {
      id: "system" as SettingSection,
      label: t("settings.system.title"),
      icon: SlidersHorizontal,
    },
    {
      id: "filePreview" as SettingSection,
      label: t("settings.filePreview.title"),
      icon: ScanEye,
    },
    {
      id: "ccs" as SettingSection,
      label: t("cc-switch.settings.title"),
      icon: CcSwitchLogo,
    },
    {
      id: "editor" as SettingSection,
      label: t("editor.title"),
      icon: SquarePen,
    },
    {
      id: "mdEditor" as SettingSection,
      label: t("mdEditor.settings.title"),
      icon: FileText,
    },
    {
      id: "taskManager" as SettingSection,
      label: t("taskManager.settings.menuLabel"),
      icon: Activity,
    },
    {
      id: "runtime" as SettingSection,
      label: t("runtime.title"),
      icon: Cpu,
    },
    {
      id: "codeg" as SettingSection,
      label: t("codeg.settings.title"),
      icon: Code2,
    },
    // A developer's partition: it edits the paths of a Codeg checkout, so a
    // packaged build has nothing for it to point at.
    ...(DEV_BUILD
      ? [
          {
            id: "codegDev" as SettingSection,
            label: t("codeg.settings.devTitle"),
            icon: Wrench,
          },
        ]
      : []),
  ];

  return (
    <WindowFrame
      titleBar={<TitleBar title={t("settings.title")} showPin showMaximize={false} />}
      contentClassName="flex flex-1 overflow-hidden"
    >
      <aside className="border-border flex w-[calc(10rem+5px)] shrink-0 flex-col border-r px-2 py-4">
        <nav
          ref={navRef}
          className={cn(
            "min-h-0 flex-1 space-y-1 overflow-y-auto",
            !sidebarScrollbar && "scrollbar-none"
          )}
        >
          {menuItems.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveSection(item.id)}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "focus-visible:outline-foreground flex w-full items-start gap-2 rounded-md px-2 py-2 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2",
                  active
                    ? "bg-accent text-accent-foreground font-medium"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                )}
              >
                <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span className="min-w-0 break-words">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      <div
        ref={scrollRef}
        tabIndex={-1}
        className="@container min-w-0 flex-1 overflow-auto outline-none"
      >
        <div className="p-4">
          {activeSection === "appearance" && <AppearanceSection />}

          {activeSection === "archive" && <ArchiveSection />}

          {activeSection === "autostart" && <AutostartSection />}

          {activeSection === "shortcut" && <ShortcutSection />}

          {activeSection === "terminal" && <TerminalSection />}

          {activeSection === "plugins" && <PluginsSection />}

          {activeSection === "proxy" && <ProxySection />}

          {activeSection === "download" && <DownloadSection />}

          {activeSection === "oneMail" && <OneMailSection />}

          {activeSection === "data" && <DataSection />}

          {activeSection === "system" && <SystemSection />}

          {activeSection === "filePreview" && <FilePreviewSection />}

          {activeSection === "ccs" && <CcsAppConfigSection />}

          {activeSection === "editor" && <EditorSection />}

          {activeSection === "mdEditor" && <MdEditorSection />}

          {activeSection === "taskManager" && <TaskManagerSection />}

          {activeSection === "runtime" && <RuntimeSection />}

          {activeSection === "codeg" && <CodegSection mode="installed" />}

          {activeSection === "codegDev" && DEV_BUILD && <CodegSection mode="dev" />}
        </div>
      </div>
    </WindowFrame>
  );
}
