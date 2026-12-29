import { useEffect, useId, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { FontFamilySelect } from "@/components/font-family-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAppTranslation } from "@/hooks/use-app-translation";
import {
  TERMINAL_SETTINGS_CHANGED_EVENT,
  terminalGetSettings,
  terminalSaveSettings,
  type TerminalSettings,
} from "@/commands";
import type { TerminalAppearancePrefs } from "@/commands";
import { DEFAULT_TERMINAL_APPEARANCE, loadTerminalSettingsOnce } from "@/lib/terminal/settings";
import { TerminalProfiles } from "./terminal-profiles";

/** Sample text for the font preview, showing the glyphs terminals care about. */
const PREVIEW = "C:\\Users> git status  →  ✓  λ ≠ ≥  0O 1lI";

/** Delay before an appearance edit is written to disk. */
const SAVE_DEBOUNCE_MS = 400;

const FONT_WEIGHTS = [
  { value: 400, labelKey: "settings.terminal.fontWeightNormal" },
  { value: 500, labelKey: "settings.terminal.fontWeightMedium" },
  { value: 600, labelKey: "settings.terminal.fontWeightSemibold" },
  { value: 700, labelKey: "settings.terminal.fontWeightBold" },
] as const;

function NumberField({
  label,
  hint,
  unit,
  value,
  min,
  max,
  step,
  integer = false,
  onChange,
}: {
  label: string;
  hint?: string;
  unit?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  integer?: boolean;
  onChange: (n: number) => void;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const [text, setText] = useState(String(value));

  // Follow the stored value when it changes from outside (reset, another window).
  useEffect(() => {
    setText(String(value));
  }, [value]);

  const commit = () => {
    const trimmed = text.trim();
    const parsed = Number(trimmed);
    if (trimmed === "" || !Number.isFinite(parsed)) {
      setText(String(value));
      return;
    }
    const clamped = Math.min(max, Math.max(min, parsed));
    const next = integer ? Math.round(clamped) : Math.round(clamped * 1000) / 1000;
    setText(String(next));
    if (next !== value) onChange(next);
  };

  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="text-sm font-medium">
          {label}
        </label>
        {hint ? (
          <p id={hintId} className="text-muted-foreground mt-0.5 text-xs">
            {hint}
          </p>
        ) : null}
      </div>
      <div className="grid shrink-0 grid-cols-[6rem_2rem] items-center gap-2">
        <Input
          id={id}
          type="number"
          inputMode={Number.isInteger(step) ? "numeric" : "decimal"}
          className="w-full tabular-nums"
          value={text}
          min={min}
          max={max}
          step={step}
          aria-describedby={hintId}
          onChange={(event) => setText(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              event.preventDefault();
              setText(String(value));
            }
          }}
        />
        <span className="text-muted-foreground text-xs">{unit ?? ""}</span>
      </div>
    </div>
  );
}

function ToggleRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="text-sm font-medium">
          {label}
        </label>
        {hint ? (
          <p id={hintId} className="text-muted-foreground mt-0.5 text-xs">
            {hint}
          </p>
        ) : null}
      </div>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        aria-describedby={hintId}
        onChange={(e) => onChange(e.target.checked)}
        className="accent-primary size-4 shrink-0"
      />
    </div>
  );
}

export function TerminalSection() {
  const { t } = useAppTranslation();
  const [settings, setSettings] = useState<TerminalSettings | null>(null);
  const fontLabelId = useId();
  const fontSelectId = useId();
  const fontHintId = `${fontSelectId}-hint`;
  const fallbackLabelId = useId();
  const fallbackSelectId = useId();
  const fallbackHintId = `${fallbackSelectId}-hint`;
  const weightId = useId();
  const saveTimer = useRef<number | null>(null);
  const pendingSave = useRef<TerminalSettings | null>(null);
  // The latest committed settings, readable synchronously from event handlers.
  const settingsRef = useRef<TerminalSettings | null>(null);
  const revision = useRef(0);

  // The profile editor window saves through terminal_save_profile, which
  // broadcasts this event; reload so the profile list stays current.
  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    void loadTerminalSettingsOnce()
      .then((loaded) => {
        if (disposed) return;
        settingsRef.current = loaded;
        setSettings(loaded);
      })
      .catch(() => {});
    void listen(TERMINAL_SETTINGS_CHANGED_EVENT, () => {
      void terminalGetSettings()
        .then((loaded) => {
          if (disposed) return;
          // Keep a pending appearance edit on top of the reloaded profiles.
          const pending = pendingSave.current;
          if (pending) {
            const merged = { ...loaded, appearance: pending.appearance };
            pendingSave.current = merged;
            settingsRef.current = merged;
            setSettings(merged);
          } else {
            settingsRef.current = loaded;
            setSettings(loaded);
          }
        })
        .catch(() => {});
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const cancelTimer = () => {
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
  };

  const persist = (next: TerminalSettings) => {
    const started = revision.current;
    void terminalSaveSettings(next)
      .then((saved) => {
        // Only reflect the saved value when no newer local edit happened since.
        if (revision.current !== started) return;
        settingsRef.current = saved;
        setSettings(saved);
      })
      .catch(() => {});
  };

  /**
   * The single save queue for the whole section: appearance and profiles share
   * it so one debounced write can never overwrite the other's newer value.
   */
  const commit = (next: TerminalSettings, debounced: boolean) => {
    revision.current += 1;
    settingsRef.current = next;
    setSettings(next);
    if (debounced) {
      pendingSave.current = next;
      cancelTimer();
      saveTimer.current = window.setTimeout(() => {
        saveTimer.current = null;
        const value = pendingSave.current;
        pendingSave.current = null;
        if (value) persist(value);
      }, SAVE_DEBOUNCE_MS);
    } else {
      cancelTimer();
      pendingSave.current = null;
      persist(next);
    }
  };

  // Flush a debounced edit when the settings window closes.
  useEffect(() => {
    return () => {
      if (saveTimer.current !== null) {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      const pending = pendingSave.current;
      pendingSave.current = null;
      if (pending) void terminalSaveSettings(pending).catch(() => {});
    };
  }, []);

  const appearance = settings?.appearance ?? DEFAULT_TERMINAL_APPEARANCE;
  const getSettings = () => settingsRef.current;

  const update = (patch: Partial<TerminalAppearancePrefs>) => {
    const current = settingsRef.current;
    if (!current) return;
    commit({ ...current, appearance: { ...current.appearance, ...patch } }, true);
  };

  const reset = () => {
    const current = settingsRef.current;
    if (!current) return;
    commit({ ...current, appearance: { ...DEFAULT_TERMINAL_APPEARANCE } }, false);
  };

  const currentWeight = FONT_WEIGHTS.some((option) => option.value === appearance.fontWeight)
    ? appearance.fontWeight
    : FONT_WEIGHTS[0].value;

  return (
    <div className="space-y-4">
      <div>
        <h2 className="mb-1 text-lg font-semibold">{t("settings.terminal.title")}</h2>
        <p className="text-muted-foreground text-sm">{t("settings.terminal.description")}</p>
      </div>

      <div className="space-y-0 divide-y">
        <div className="py-2.5">
          <label id={fontLabelId} htmlFor={fontSelectId} className="text-sm font-medium">
            {t("settings.terminal.font")}
          </label>
          <p id={fontHintId} className="text-muted-foreground mt-0.5 text-xs">
            {t("settings.terminal.fontHint", {
              defaultValue: "The preview shows the glyphs a terminal needs to tell apart.",
            })}
          </p>
          <FontFamilySelect
            id={fontSelectId}
            aria-labelledby={fontLabelId}
            aria-describedby={fontHintId}
            className="mt-1.5"
            value={appearance.fontFamily}
            onChange={(fontFamily) => update({ fontFamily })}
            preview={PREVIEW}
          />
        </div>

        <div className="py-2.5">
          <label id={fallbackLabelId} htmlFor={fallbackSelectId} className="text-sm font-medium">
            {t("settings.terminal.fallbackFont")}
          </label>
          <p id={fallbackHintId} className="text-muted-foreground mt-0.5 text-xs">
            {t("settings.terminal.fallbackFontHint")}
          </p>
          <FontFamilySelect
            id={fallbackSelectId}
            aria-labelledby={fallbackLabelId}
            aria-describedby={fallbackHintId}
            className="mt-1.5"
            value={appearance.fallbackFontFamily}
            onChange={(fallbackFontFamily) => update({ fallbackFontFamily })}
            defaultLabel={t("settings.terminal.fallbackFontNone")}
          />
        </div>

        <NumberField
          label={t("settings.terminal.fontSize")}
          unit="px"
          value={appearance.fontSize}
          min={6}
          max={72}
          step={1}
          onChange={(n) => update({ fontSize: n })}
        />
        <NumberField
          label={t("settings.terminal.lineHeight")}
          hint={t("settings.terminal.lineHeightHint")}
          value={appearance.lineHeight}
          min={1}
          max={3}
          step={0.1}
          onChange={(lineHeight) => update({ lineHeight })}
        />
        <NumberField
          label={t("settings.terminal.columnWidth")}
          hint={t("settings.terminal.columnWidthHint")}
          value={appearance.columnWidth}
          min={0.5}
          max={2}
          step={0.1}
          onChange={(columnWidth) => update({ columnWidth })}
        />
        <div className="flex items-center justify-between gap-4 py-2.5">
          <label htmlFor={weightId} className="text-sm font-medium">
            {t("settings.terminal.fontWeight")}
          </label>
          <Select
            value={String(currentWeight)}
            onValueChange={(value) => {
              const fontWeight = Number(value);
              update({ fontWeight, fontWeightBold: fontWeight });
            }}
          >
            <SelectTrigger id={weightId} className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FONT_WEIGHTS.map((option) => (
                <SelectItem key={option.value} value={String(option.value)}>
                  {t(option.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <NumberField
          label={t("settings.terminal.tabStopWidth")}
          value={appearance.tabStopWidth}
          min={1}
          max={16}
          step={1}
          integer
          onChange={(n) => update({ tabStopWidth: n })}
        />
        <ToggleRow
          label={t("settings.terminal.autoWrap")}
          hint={t("settings.terminal.autoWrapHint")}
          checked={appearance.autoWrap}
          onChange={(v) => update({ autoWrap: v })}
        />
        <ToggleRow
          label={t("settings.terminal.highlightCurrentLine")}
          hint={t("settings.terminal.highlightCurrentLineHint")}
          checked={appearance.highlightCurrentLine}
          onChange={(v) => update({ highlightCurrentLine: v })}
        />
      </div>

      <div>
        <Button variant="outline" size="sm" onClick={reset}>
          {t("settings.terminal.reset")}
        </Button>
      </div>

      <TerminalProfiles settings={settings} getSettings={getSettings} onCommit={commit} />
    </div>
  );
}
