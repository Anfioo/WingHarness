import { useEffect, useState } from "react";
import { Moon, Sun, Info, Settings, Wrench } from "lucide-react";
import { useTheme } from "@/components/theme-provider";
import { devtoolsStatus, openDevtools } from "@/commands";
import { createWindow } from "@/lib/window";
import { TitleBar } from "@/components/title-bar";
import { MemoryMeter } from "@/components/memory-meter";
import { LanguageToggle } from "@/components/toggle/language-toggle";
import { useAppTranslation } from "@/hooks/use-app-translation";

import { useUpdater } from "@/hooks/use-updater";

export function MainTitleBar() {
  const { theme, setTheme } = useTheme();
  const { t } = useAppTranslation();
  const { hasUpdate, availableVersion } = useUpdater();
  const [devToolsEnabled, setDevToolsEnabled] = useState(false);

  // The System setting is applied at startup; changes prompt a restart, so
  // reading it once on mount stays in sync with the running process.
  useEffect(() => {
    void devtoolsStatus()
      .then((status) => setDevToolsEnabled(status.enabled))
      .catch(() => setDevToolsEnabled(false));
  }, []);

  const handleToggleTheme = () => {
    setTheme(theme === "dark" ? "light" : "dark");
  };

  const handleOpenAbout = async () => {
    await createWindow("about", {
      title: t("about.title"),
      url: "/about",
      width: 520,
      height: 640,
      resizable: false,
      maximizable: false,
      minimizable: false,
      decorations: false,
      transparent: true,
      shadow: false,
      parent: "main",
    });
  };

  const handleOpenSettings = async () => {
    await createWindow("settings", {
      title: t("settings.title"),
      url: "/settings",
      width: 720,
      height: 600,
      minWidth: 560,
      minHeight: 480,
      resizable: true,
      maximizable: true,
      minimizable: false,
      decorations: false,
      transparent: true,
      shadow: false,
      parent: "main",
    });
  };

  return (
    <TitleBar
      title={t("app.title")}
      leftActions={
        <>
          <MemoryMeter />
          {devToolsEnabled && (
            <button
              onClick={() => void openDevtools()}
              className="title-bar-btn text-muted-foreground! focus-visible:outline-foreground mr-1 focus-visible:outline-2 focus-visible:-outline-offset-2"
              aria-label={t("windowMenu.devtools")}
              title={t("windowMenu.devtools")}
            >
              <Wrench className="h-4 w-4" />
            </button>
          )}
        </>
      }
      rightActions={
        <>
          <button
            onClick={handleOpenSettings}
            className="title-bar-btn text-muted-foreground! focus-visible:outline-foreground mr-1 focus-visible:outline-2 focus-visible:-outline-offset-2"
            aria-label={t("settings.button")}
          >
            <Settings className="h-4 w-4" />
          </button>

          <button
            onClick={handleOpenAbout}
            className="title-bar-btn text-muted-foreground! focus-visible:outline-foreground relative mr-1 focus-visible:outline-2 focus-visible:-outline-offset-2"
            aria-label={
              hasUpdate
                ? `${t("about.button")} — ${t("updater.versionAvailable", { version: availableVersion })}`
                : t("about.button")
            }
            title={
              hasUpdate
                ? t("updater.versionAvailable", { version: availableVersion })
                : t("about.button")
            }
          >
            <Info className="h-4 w-4" />
            {hasUpdate && (
              <span
                className="ring-background absolute top-1 right-1 size-1.5 rounded-full bg-red-600 ring-2 dark:bg-red-400"
                aria-hidden="true"
              />
            )}
          </button>

          <LanguageToggle />

          <button
            onClick={handleToggleTheme}
            className="title-bar-btn text-muted-foreground! focus-visible:outline-foreground mr-0.5 focus-visible:outline-2 focus-visible:-outline-offset-2"
            aria-label={t("theme.toggle")}
          >
            {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </>
      }
    />
  );
}
