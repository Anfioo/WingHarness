import { useId, useMemo, useState } from "react";
import { Check, Monitor, Moon, PanelLeft, Search, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { LanguageToggle } from "@/components/toggle/language-toggle";
import { resolveMode, useTheme } from "@/components/theme-provider";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useConfigDraft } from "@/hooks/use-config-draft";
import { createWindow } from "@/lib/window";
import { cn } from "@/lib/utils";
import { DEFAULT_PRESET_ID, THEME_PRESETS, previewColors } from "@/lib/theme/presets";

/** The card face: the preset's own colors, so a choice is judged off the theme itself. */
function PresetPreview({ id, mode }: { id: string; mode: "light" | "dark" }) {
  const colors = previewColors(id, mode);
  return (
    <span
      className="flex h-16 flex-col justify-between border-b p-2"
      style={{ backgroundColor: colors.background, borderColor: colors.border }}
    >
      <span className="text-sm leading-none font-semibold" style={{ color: colors.foreground }}>
        Aa
      </span>
      <span className="flex items-center gap-1">
        <span className="h-3 w-3 rounded-full" style={{ backgroundColor: colors.primary }} />
        <span className="h-3 w-3 rounded-full" style={{ backgroundColor: colors.secondary }} />
        <span className="h-3 w-3 rounded-full" style={{ backgroundColor: colors.accent }} />
        <span
          className="ms-auto h-3 w-8 rounded-sm border"
          style={{ borderColor: colors.border }}
        />
      </span>
    </span>
  );
}

/** Only rendered inside `WindowFrame`, which is what mounts the `ThemeProvider` this reads. */
export function AppearanceSection() {
  const { t } = useAppTranslation();
  const { theme, setTheme, preset, setPreset } = useTheme();
  const { draft, setDraft, loading } = useConfigDraft("appearance");
  const [query, setQuery] = useState("");
  const themeLabelId = useId();
  const languageLabelId = useId();
  const sidebarScrollbarId = useId();
  const modes = [
    { id: "light" as const, icon: Sun, label: t("settings.appearance.light") },
    { id: "dark" as const, icon: Moon, label: t("settings.appearance.dark") },
    { id: "system" as const, icon: Monitor, label: t("settings.appearance.system") },
  ];

  const mode = resolveMode(theme);

  // The board needs more room than this window, so it opens as its own window.
  const openSidebarManager = () => {
    void createWindow("sidebar-manager", {
      title: t("sidebarManager.title"),
      url: "/sidebar-manager",
      width: 720,
      height: 680,
      resizable: true,
      maximizable: true,
      minimizable: false,
      decorations: false,
      transparent: true,
      shadow: false,
      parent: "settings",
    });
  };

  // The default theme has no entry of its own — it is what the stylesheet already
  // says — so its card is built here and pinned to the front.
  const cards = useMemo(() => {
    const all = [
      { id: DEFAULT_PRESET_ID, label: t("settings.appearance.presetDefault") },
      ...THEME_PRESETS.map(({ id, label }) => ({ id, label })),
    ];
    const needle = query.trim().toLowerCase();
    if (!needle) return all;
    return all.filter(
      ({ id, label }) => label.toLowerCase().includes(needle) || id.toLowerCase().includes(needle)
    );
  }, [query, t]);

  return (
    <div className="space-y-4">
      <div>
        <h2 className="mb-1 text-lg font-semibold">{t("settings.appearance.title")}</h2>
        <p className="text-muted-foreground text-sm">{t("settings.appearance.description")}</p>
      </div>

      <div className="space-y-0">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
          <span id={themeLabelId} className="text-sm font-medium">
            {t("settings.appearance.theme")}
          </span>
          <div
            role="group"
            aria-labelledby={themeLabelId}
            className="ms-auto flex flex-wrap items-center justify-end gap-2"
          >
            {modes.map(({ id, icon: Icon, label }) => {
              const active = theme === id;
              return (
                <Button
                  key={id}
                  type="button"
                  variant={active ? "default" : "outline"}
                  size="sm"
                  aria-pressed={active}
                  onClick={() => setTheme(id)}
                  className="focus-visible:outline-foreground flex items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-offset-2"
                >
                  <Icon aria-hidden="true" className="size-3.5" />
                  {label}
                  {active && <Check aria-hidden="true" className="size-3.5" />}
                </Button>
              );
            })}
          </div>
        </div>

        <div className="border-t" />

        <div className="flex items-center justify-between gap-3 py-2.5">
          <span id={languageLabelId} className="text-sm font-medium">
            {t("settings.appearance.language")}
          </span>
          <LanguageToggle showLabel />
        </div>

        <div className="border-t" />

        <div className="flex flex-wrap items-center justify-between gap-3 py-2.5">
          <div className="min-w-0 flex-1 basis-52 pe-4">
            <p className="text-sm font-medium">{t("settings.appearance.sidebarManager")}</p>
            <p className="text-muted-foreground mt-0.5 text-xs">
              {t("settings.appearance.sidebarManagerDesc")}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="ms-auto shrink-0"
            onClick={openSidebarManager}
          >
            <PanelLeft aria-hidden="true" className="size-3.5" />
            {t("settings.appearance.sidebarManagerOpen")}
          </Button>
        </div>

        <div className="border-t" />

        <div className="flex flex-wrap items-center justify-between gap-3 py-2.5">
          <div className="min-w-0 flex-1 basis-52 pe-4">
            <label htmlFor={sidebarScrollbarId} className="text-sm font-medium">
              {t("settings.appearance.sidebarScrollbar")}
            </label>
            <p className="text-muted-foreground mt-0.5 text-xs">
              {t("settings.appearance.sidebarScrollbarDesc")}
            </p>
          </div>
          <Switch
            id={sidebarScrollbarId}
            checked={draft?.sidebarScrollbar ?? false}
            disabled={loading || !draft}
            onCheckedChange={(checked) =>
              setDraft((current) => (current ? { ...current, sidebarScrollbar: checked } : current))
            }
            className="ms-auto shrink-0"
          />
        </div>
      </div>

      <div className="border-t" />

      <div className="space-y-3">
        <div>
          <label className="text-sm font-medium">{t("settings.appearance.preset")}</label>
          <p className="text-muted-foreground mt-0.5 text-xs">
            {t("settings.appearance.presetFontsHint")}
          </p>
        </div>

        <div className="relative">
          <Search className="text-muted-foreground absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("settings.appearance.presetSearch")}
            aria-label={t("settings.appearance.presetSearch")}
            className="h-8 ps-8 text-sm"
          />
        </div>

        {cards.length === 0 ? (
          <p className="text-muted-foreground py-6 text-center text-sm">
            {t("settings.appearance.presetNoResults")}
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {cards.map(({ id, label }) => {
              const active = preset === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setPreset(id)}
                  aria-pressed={active}
                  className={cn(
                    "focus-visible:outline-foreground overflow-hidden rounded-lg border text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2",
                    active ? "border-primary ring-primary ring-1" : "hover:border-foreground/30"
                  )}
                >
                  <PresetPreview id={id} mode={mode} />
                  <span className="flex items-center gap-1 px-2 py-1.5">
                    <span className="truncate text-xs" title={label}>
                      {label}
                    </span>
                    {active && <Check className="text-primary ms-auto h-3.5 w-3.5 shrink-0" />}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
