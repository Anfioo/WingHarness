import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { FontFamilySelect } from "@/components/font-family-select";
import { Badge } from "@/components/ui/badge";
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
import {
  terminalSaveSettings,
  terminalWindowsImport,
  type TerminalProfile,
  type TerminalSettings,
} from "@/commands";
import { TERMINAL_SCHEMES } from "@/lib/terminal/schemes";
import { cn } from "@/lib/utils";

/** Delay before an edit in a text field is written to disk. */
const SAVE_DEBOUNCE_MS = 400;

/** Radix selects cannot carry an empty value, so "inherit" gets a sentinel. */
const INHERIT_VALUE = "__inherit__";

const FONT_WEIGHTS = [
  { value: 400, labelKey: "settings.terminal.fontWeightNormal" },
  { value: 500, labelKey: "settings.terminal.fontWeightMedium" },
  { value: 600, labelKey: "settings.terminal.fontWeightSemibold" },
  { value: 700, labelKey: "settings.terminal.fontWeightBold" },
] as const;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

function newId(): string {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `p-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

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

function ProfileEditor({
  profile,
  onUpdate,
}: {
  profile: TerminalProfile;
  onUpdate: (patch: Partial<TerminalProfile>, debounced?: boolean) => void;
}) {
  const { t } = useAppTranslation();
  const colorSchemeId = useId();
  const hiddenId = useId();
  const hiddenHintId = `${hiddenId}-hint`;
  const weightId = useId();

  const nameError =
    profile.name.trim() === "" ? t("settings.terminal.profileNameRequired") : undefined;

  const weightValue =
    profile.fontWeight !== null && FONT_WEIGHTS.some((o) => o.value === profile.fontWeight)
      ? String(profile.fontWeight)
      : INHERIT_VALUE;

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
            label={t("settings.terminal.profileIcon")}
            hint={t("settings.terminal.profileIconHint")}
            value={profile.icon}
            onChange={(icon) => onUpdate({ icon })}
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
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={INHERIT_VALUE}>
                  {t("settings.terminal.profileColorSchemeInherit")}
                </SelectItem>
                {TERMINAL_SCHEMES.map((scheme) => (
                  <SelectItem key={scheme.id} value={scheme.id}>
                    {scheme.label}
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

export function TerminalProfiles({
  settings,
  onSaved,
}: {
  settings: TerminalSettings | null;
  onSaved: (next: TerminalSettings) => void;
}) {
  const { t } = useAppTranslation();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const saveTimer = useRef<number | null>(null);
  const pendingSave = useRef<TerminalSettings | null>(null);
  const revision = useRef(0);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const latestSettings = useRef<TerminalSettings | null>(settings);
  latestSettings.current = settings;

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
        if (revision.current === started) onSavedRef.current(saved);
      })
      .catch(() => {});
  };

  // Write the latest debounced edit when the settings window closes.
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

  if (!settings) {
    return <div aria-hidden className="bg-muted h-24 animate-pulse rounded-md" />;
  }

  const profileSettings = settings;
  const profiles = profileSettings.profiles;
  const selected = profiles.find((profile) => profile.id === selectedId) ?? null;

  const commit = (next: TerminalSettings, debounced: boolean) => {
    revision.current += 1;
    onSavedRef.current(next);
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

  const updateProfile = (id: string, patch: Partial<TerminalProfile>, debounced = true) => {
    const current = latestSettings.current;
    if (!current) return;
    commit(
      {
        ...current,
        profiles: current.profiles.map((profile) =>
          profile.id === id ? { ...profile, ...patch } : profile
        ),
      },
      debounced
    );
  };

  const addProfile = () => {
    const id = newId();
    const profile: TerminalProfile = {
      id,
      name: t("settings.terminal.profileNewName"),
      commandLine: "",
      startingDirectory: "",
      icon: "",
      tabTitle: "",
      tabColor: "",
      hidden: false,
      colorScheme: "",
      fontFamily: null,
      fallbackFontFamily: null,
      fontSize: null,
      lineHeight: null,
      columnWidth: null,
      fontWeight: null,
      fontWeightBold: null,
    };
    commit({ ...profileSettings, profiles: [...profiles, profile] }, false);
    setSelectedId(id);
    setConfirmDeleteId(null);
  };

  const setDefaultProfile = (id: string) => {
    commit({ ...profileSettings, defaultProfileId: id }, false);
  };

  const deleteProfile = (id: string) => {
    commit(
      {
        ...profileSettings,
        profiles: profiles.filter((profile) => profile.id !== id),
        defaultProfileId:
          profileSettings.defaultProfileId === id ? "" : profileSettings.defaultProfileId,
      },
      false
    );
    if (selectedId === id) setSelectedId(null);
    setConfirmDeleteId(null);
  };

  const importProfiles = async () => {
    setImporting(true);
    try {
      const result = await terminalWindowsImport();
      if (result.profiles.length === 0) {
        toast.info(t("settings.terminal.profilesImportEmpty"));
        return;
      }
      const current = latestSettings.current;
      if (!current) return;
      const taken = new Set(
        current.profiles.map((profile) => profile.name.trim().toLowerCase()).filter(Boolean)
      );
      const additions: TerminalProfile[] = [];
      for (const profile of result.profiles) {
        const key = profile.name.trim().toLowerCase();
        if (!key || taken.has(key)) continue;
        taken.add(key);
        additions.push({ ...profile, id: newId() });
      }
      commit({ ...current, profiles: [...current.profiles, ...additions] }, false);
      toast.success(t("settings.terminal.profilesImportSuccess", { count: additions.length }));
    } catch (error) {
      toast.error(t("settings.terminal.profilesImportFailed", { error: errorText(error) }));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-base font-semibold">{t("settings.terminal.profilesTitle")}</h3>
          <p className="text-muted-foreground mt-0.5 text-sm">
            {t("settings.terminal.profilesDescription")}
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button variant="outline" size="sm" onClick={addProfile}>
            {t("settings.terminal.profileAdd")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={importing}
            onClick={() => void importProfiles()}
          >
            {t("settings.terminal.profilesImport")}
          </Button>
        </div>
      </div>

      {profiles.length === 0 ? (
        <p className="text-muted-foreground rounded-md border border-dashed px-3 py-4 text-sm">
          {t("settings.terminal.profilesEmpty")}
        </p>
      ) : (
        <div className="divide-y rounded-md border">
          {profiles.map((profile) => {
            const isDefault = profile.id === profileSettings.defaultProfileId;
            const isSelected = profile.id === selectedId;
            const confirming = profile.id === confirmDeleteId;
            return (
              <div
                key={profile.id}
                className={cn(
                  "flex flex-wrap items-center gap-3 px-3 py-2.5",
                  isSelected && "bg-accent/50"
                )}
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 basis-48 text-left"
                  onClick={() => setSelectedId(profile.id)}
                >
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-medium">
                      {profile.name.trim() || t("settings.terminal.profileNewName")}
                    </span>
                    {isDefault ? (
                      <Badge variant="secondary">
                        {t("settings.terminal.profileDefaultBadge")}
                      </Badge>
                    ) : null}
                    {profile.hidden ? (
                      <Badge variant="outline">{t("settings.terminal.profileHiddenBadge")}</Badge>
                    ) : null}
                  </span>
                  <span className="text-muted-foreground mt-0.5 block truncate text-xs">
                    {profile.commandLine.trim() || t("localTerminal.defaultShell")}
                  </span>
                </button>

                {confirming ? (
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <span className="text-xs">
                      {t("settings.terminal.profileDeleteConfirm", { name: profile.name })}
                    </span>
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => deleteProfile(profile.id)}
                    >
                      {t("settings.terminal.profileDelete")}
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setConfirmDeleteId(null)}>
                      {t("settings.terminal.profileCancel")}
                    </Button>
                  </div>
                ) : (
                  <div className="flex shrink-0 items-center gap-1.5">
                    {!isDefault ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setDefaultProfile(profile.id)}
                      >
                        {t("settings.terminal.profileSetDefault")}
                      </Button>
                    ) : null}
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setConfirmDeleteId(profile.id)}
                    >
                      {t("settings.terminal.profileDelete")}
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {selected ? (
        <ProfileEditor
          key={selected.id}
          profile={selected}
          onUpdate={(patch, debounced) => updateProfile(selected.id, patch, debounced)}
        />
      ) : null}
    </div>
  );
}
