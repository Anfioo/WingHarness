import { useEffect, useId, useState } from "react";
import { FontFamilySelect } from "@/components/font-family-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { terminalSaveSettings, type TerminalSettings } from "@/commands";
import type { TerminalAppearancePrefs } from "@/commands";
import { DEFAULT_TERMINAL_APPEARANCE, loadTerminalSettingsOnce } from "@/lib/terminal/settings";

/** Sample text for the font preview, showing the glyphs terminals care about. */
const PREVIEW = "C:\\Users> git status  →  ✓  λ ≠ ≥  0O 1lI";

const NUMBER_MIN = 1;
const NUMBER_MAX = 64;

function NumberField({
  label,
  hint,
  unit,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  unit?: string;
  value: number;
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
    const next = Math.min(NUMBER_MAX, Math.max(NUMBER_MIN, parsed));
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
          inputMode="numeric"
          className="w-full tabular-nums"
          value={text}
          min={NUMBER_MIN}
          max={NUMBER_MAX}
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

  // The settings window is the only writer of terminal.json, so it does not
  // listen for the change event; the loaded value is the initial state.
  useEffect(() => {
    let disposed = false;
    void loadTerminalSettingsOnce()
      .then((loaded) => {
        if (!disposed) setSettings(loaded);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, []);

  const appearance = settings?.appearance ?? DEFAULT_TERMINAL_APPEARANCE;

  const update = (patch: Partial<TerminalAppearancePrefs>) => {
    if (!settings) return;
    const next: TerminalSettings = {
      ...settings,
      appearance: { ...settings.appearance, ...patch },
    };
    setSettings(next);
    void terminalSaveSettings(next).then(setSettings);
  };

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

        <NumberField
          label={t("settings.terminal.fontSize")}
          unit="px"
          value={appearance.fontSize}
          onChange={(n) => update({ fontSize: n })}
        />
        <NumberField
          label={t("settings.terminal.tabStopWidth")}
          value={appearance.tabStopWidth}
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
        <Button
          variant="outline"
          size="sm"
          onClick={() => update({ ...DEFAULT_TERMINAL_APPEARANCE })}
        >
          {t("settings.terminal.reset")}
        </Button>
      </div>
    </div>
  );
}
