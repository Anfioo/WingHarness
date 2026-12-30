import { useEffect, useId, useState, type ReactNode } from "react";
import { FontFamilySelect } from "@/components/font-family-select";
import { ProfileIconField } from "@/components/terminal/profile-icon-field";
import { SchemeSwatch } from "@/components/terminal/scheme-swatch";
import { useTerminalTheme } from "@/components/terminal/xterm-host";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { TerminalProfile } from "@/commands";
import { TERMINAL_SCHEMES } from "@/lib/terminal/schemes";
import { cn } from "@/lib/utils";

/** Radix selects cannot carry an empty value, so "inherit" gets a sentinel. */
const INHERIT_VALUE = "__inherit__";

const FONT_WEIGHTS = [
  { value: 400, labelKey: "settings.terminal.fontWeightNormal" },
  { value: 500, labelKey: "settings.terminal.fontWeightMedium" },
  { value: 600, labelKey: "settings.terminal.fontWeightSemibold" },
  { value: 700, labelKey: "settings.terminal.fontWeightBold" },
] as const;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** Two-column form row: label and hint on the left, control on the right. */
function Row({
  label,
  hint,
  htmlFor,
  hintId,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  hintId?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[11rem_minmax(0,1fr)] items-start gap-4 py-2.5">
      <div className="min-w-0">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="text-sm font-medium">
            {label}
          </label>
        ) : (
          <span className="text-sm font-medium">{label}</span>
        )}
        {hint ? (
          <p id={hintId} className="text-muted-foreground mt-0.5 text-xs">
            {hint}
          </p>
        ) : null}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function TextField({
  label,
  hint,
  value,
  placeholder,
  mono,
  error,
  onChange,
}: {
  label: string;
  hint?: string;
  value: string;
  placeholder?: string;
  mono?: boolean;
  error?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;

  return (
    <Row label={label} hint={hint} hintId={hintId} htmlFor={id}>
      <div>
        <Input
          id={id}
          className={cn("w-full", mono && "font-mono")}
          value={value}
          placeholder={placeholder}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => onChange(event.target.value)}
        />
        {error ? (
          <p id={errorId} className="text-destructive mt-1 text-xs">
            {error}
          </p>
        ) : null}
      </div>
    </Row>
  );
}

function NullableNumberField({
  label,
  value,
  placeholder,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number | null;
  placeholder?: string;
  min: number;
  max: number;
  step: number;
  onChange: (value: number | null) => void;
}) {
  const id = useId();
  const format = (n: number | null) => (n === null ? "" : String(n));
  const [text, setText] = useState(format(value));

  // Follow the stored value when switching profiles or inheriting again.
  useEffect(() => {
    setText(format(value));
  }, [value]);

  const commit = () => {
    const trimmed = text.trim();
    if (trimmed === "") {
      setText("");
      if (value !== null) onChange(null);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setText(format(value));
      return;
    }
    const clamped = Math.min(max, Math.max(min, parsed));
    const next = Math.round(clamped * 1000) / 1000;
    setText(String(next));
    if (next !== value) onChange(next);
  };

  return (
    <Row label={label} htmlFor={id}>
      <Input
        id={id}
        type="number"
        inputMode={Number.isInteger(step) ? "numeric" : "decimal"}
        className="w-32 tabular-nums"
        value={text}
        placeholder={placeholder}
        min={min}
        max={max}
        step={step}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            event.preventDefault();
            setText(format(value));
          }
        }}
      />
    </Row>
  );
}

function TabColorField({
  value,
  label,
  clearLabel,
  onChange,
}: {
  value: string;
  label: string;
  clearLabel: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const [text, setText] = useState(value);

  useEffect(() => {
    setText(value);
  }, [value]);

  const commit = () => {
    const trimmed = text.trim();
    if (trimmed === "") {
      setText("");
      if (value !== "") onChange("");
      return;
    }
    if (!HEX_COLOR.test(trimmed)) {
      setText(value);
      return;
    }
    const next = trimmed.toLowerCase();
    setText(next);
    if (next !== value) onChange(next);
  };

  return (
    <Row label={label} htmlFor={id}>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={label}
          className="h-9 w-10 shrink-0 cursor-pointer rounded-md border bg-transparent p-0.5"
          value={HEX_COLOR.test(value) ? value : "#000000"}
          onChange={(event) => onChange(event.target.value.toLowerCase())}
        />
        <Input
          id={id}
          className="w-36 font-mono"
          value={text}
          placeholder="#rrggbb"
          onChange={(event) => setText(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              event.preventDefault();
              setText(value);
            }
          }}
        />
        <Button variant="outline" size="sm" disabled={value === ""} onClick={() => onChange("")}>
          {clearLabel}
        </Button>
      </div>
    </Row>
  );
}

export function ProfileEditor({
  profile,
  onUpdate,
}: {
  profile: TerminalProfile;
  onUpdate: (patch: Partial<TerminalProfile>, debounced?: boolean) => void;
}) {
  const { t } = useAppTranslation();
  const appTheme = useTerminalTheme();
  const colorSchemeId = useId();
  const iconId = useId();
  const hiddenId = useId();
  const hiddenHintId = `${hiddenId}-hint`;
  const weightId = useId();

  const nameError =
    profile.name.trim() === "" ? t("settings.terminal.profileNameRequired") : undefined;

  const weightValue =
    profile.fontWeight !== null && FONT_WEIGHTS.some((o) => o.value === profile.fontWeight)
      ? String(profile.fontWeight)
      : INHERIT_VALUE;

  const selectedScheme = profile.colorScheme
    ? TERMINAL_SCHEMES.find((scheme) => scheme.id === profile.colorScheme.toLowerCase())
    : undefined;
  const selectedTheme = selectedScheme?.theme ?? appTheme;
  const selectedLabel = selectedScheme
    ? selectedScheme.label
    : t("settings.terminal.profileColorSchemeInherit");

  return (
    <div className="space-y-4 rounded-md border p-3">
      <section>
        <h4 className="text-sm font-semibold">{t("settings.terminal.profileGeneral")}</h4>
        <div className="divide-y">
          <TextField
            label={t("settings.terminal.profileName")}
            value={profile.name}
            placeholder={t("settings.terminal.profileNamePlaceholder")}
            error={nameError}
            onChange={(name) => onUpdate({ name })}
          />
          <Row
            label={t("settings.terminal.profileIcon")}
            hint={t("settings.terminal.profileIconHint")}
            hintId={`${iconId}-hint`}
            htmlFor={iconId}
          >
            <ProfileIconField key={profile.id} id={iconId} profile={profile} onUpdate={onUpdate} />
          </Row>
          <TextField
            label={t("settings.terminal.profileCommandLine")}
            hint={t("settings.terminal.profileCommandLineHint")}
            value={profile.commandLine}
            mono
            onChange={(commandLine) => onUpdate({ commandLine })}
          />
          <TextField
            label={t("settings.terminal.profileStartingDirectory")}
            hint={t("settings.terminal.profileStartingDirectoryHint")}
            value={profile.startingDirectory}
            onChange={(startingDirectory) => onUpdate({ startingDirectory })}
          />
          <TextField
            label={t("settings.terminal.profileTabTitle")}
            hint={t("settings.terminal.profileTabTitleHint")}
            value={profile.tabTitle}
            onChange={(tabTitle) => onUpdate({ tabTitle })}
          />
          <TabColorField
            label={t("settings.terminal.profileTabColor")}
            clearLabel={t("settings.terminal.profileTabColorClear")}
            value={profile.tabColor}
            onChange={(tabColor) => onUpdate({ tabColor })}
          />
          <Row
            label={t("settings.terminal.profileHidden")}
            hint={t("settings.terminal.profileHiddenHint")}
            hintId={hiddenHintId}
            htmlFor={hiddenId}
          >
            <div className="flex h-9 items-center">
              <Switch
                id={hiddenId}
                checked={profile.hidden}
                aria-describedby={hiddenHintId}
                onCheckedChange={(hidden) => onUpdate({ hidden }, false)}
              />
            </div>
          </Row>
        </div>
      </section>

      <section>
        <h4 className="text-sm font-semibold">{t("settings.terminal.profileAppearance")}</h4>
        <div className="divide-y">
          <Row label={t("settings.terminal.profileColorScheme")} htmlFor={colorSchemeId}>
            <Select
              value={profile.colorScheme || INHERIT_VALUE}
              onValueChange={(value) =>
                onUpdate({ colorScheme: value === INHERIT_VALUE ? "" : value }, false)
              }
            >
              <SelectTrigger id={colorSchemeId} className="w-full">
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <SchemeSwatch theme={selectedTheme} />
                  <span className="truncate">{selectedLabel}</span>
                </span>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={INHERIT_VALUE}>
                  <span className="flex items-center gap-2">
                    <SchemeSwatch theme={appTheme} />
                    <span>{t("settings.terminal.profileColorSchemeInherit")}</span>
                  </span>
                </SelectItem>
                {TERMINAL_SCHEMES.map((scheme) => (
                  <SelectItem key={scheme.id} value={scheme.id}>
                    <span className="flex items-center gap-2">
                      <SchemeSwatch theme={scheme.theme} />
                      <span>{scheme.label}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Row>
          <Row label={t("settings.terminal.profileFont")}>
            <FontFamilySelect
              aria-label={t("settings.terminal.profileFont")}
              value={profile.fontFamily ?? ""}
              defaultLabel={t("settings.terminal.profileInherit")}
              onChange={(family) => onUpdate({ fontFamily: family || null }, false)}
            />
          </Row>
          <Row label={t("settings.terminal.profileFallbackFont")}>
            <FontFamilySelect
              aria-label={t("settings.terminal.profileFallbackFont")}
              value={profile.fallbackFontFamily ?? ""}
              defaultLabel={t("settings.terminal.profileInherit")}
              onChange={(family) => onUpdate({ fallbackFontFamily: family || null }, false)}
            />
          </Row>
          <NullableNumberField
            label={t("settings.terminal.profileFontSize")}
            value={profile.fontSize}
            placeholder={t("settings.terminal.profileInherit")}
            min={6}
            max={72}
            step={1}
            onChange={(fontSize) => onUpdate({ fontSize })}
          />
          <NullableNumberField
            label={t("settings.terminal.profileLineHeight")}
            value={profile.lineHeight}
            placeholder={t("settings.terminal.profileInherit")}
            min={1}
            max={3}
            step={0.1}
            onChange={(lineHeight) => onUpdate({ lineHeight })}
          />
          <NullableNumberField
            label={t("settings.terminal.profileColumnWidth")}
            value={profile.columnWidth}
            placeholder={t("settings.terminal.profileInherit")}
            min={0.5}
            max={2}
            step={0.1}
            onChange={(columnWidth) => onUpdate({ columnWidth })}
          />
          <Row label={t("settings.terminal.profileFontWeight")} htmlFor={weightId}>
            <Select
              value={weightValue}
              onValueChange={(value) => {
                if (value === INHERIT_VALUE) {
                  onUpdate({ fontWeight: null, fontWeightBold: null }, false);
                  return;
                }
                const weight = Number(value);
                onUpdate({ fontWeight: weight, fontWeightBold: weight }, false);
              }}
            >
              <SelectTrigger id={weightId} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={INHERIT_VALUE}>
                  {t("settings.terminal.profileInherit")}
                </SelectItem>
                {FONT_WEIGHTS.map((option) => (
                  <SelectItem key={option.value} value={String(option.value)}>
                    {t(option.labelKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Row>
        </div>
      </section>
    </div>
  );
}
