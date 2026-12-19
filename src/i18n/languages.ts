/**
 * Every language the interface ships in.
 *
 * The codes double as the keys stored in `sidebar.json` and as the i18next
 * language ids, so adding a language means adding an entry here and a folder
 * under `locales/<code>/`.
 */
export type LanguageCode =
  "zh-CN" | "zh-TW" | "en" | "ja" | "ko" | "fr" | "de" | "es" | "ru" | "ar" | "pt" | "it";

export type TextDirection = "ltr" | "rtl";

export interface AppLanguage {
  code: LanguageCode;
  /** The language's own name, as the picker shows it. */
  nativeName: string;
  /** English name, for tests and logs. */
  englishName: string;
  dir: TextDirection;
}

export const LANGUAGES: readonly AppLanguage[] = [
  { code: "zh-CN", nativeName: "简体中文", englishName: "Chinese (Simplified)", dir: "ltr" },
  { code: "zh-TW", nativeName: "繁體中文", englishName: "Chinese (Traditional)", dir: "ltr" },
  { code: "en", nativeName: "English", englishName: "English", dir: "ltr" },
  { code: "ja", nativeName: "日本語", englishName: "Japanese", dir: "ltr" },
  { code: "ko", nativeName: "한국어", englishName: "Korean", dir: "ltr" },
  { code: "fr", nativeName: "Français", englishName: "French", dir: "ltr" },
  { code: "de", nativeName: "Deutsch", englishName: "German", dir: "ltr" },
  { code: "es", nativeName: "Español", englishName: "Spanish", dir: "ltr" },
  { code: "ru", nativeName: "Русский", englishName: "Russian", dir: "ltr" },
  { code: "ar", nativeName: "العربية", englishName: "Arabic", dir: "rtl" },
  { code: "pt", nativeName: "Português", englishName: "Portuguese", dir: "ltr" },
  { code: "it", nativeName: "Italiano", englishName: "Italian", dir: "ltr" },
];

export const DEFAULT_LANGUAGE: LanguageCode = "en";
export const FALLBACK_LANGUAGE: LanguageCode = "en";

/** The language pair the sidebar manager's mapping dialog edits by default. */
export const DEFAULT_LANGUAGE_PAIR: [LanguageCode, LanguageCode] = ["zh-CN", "en"];

const BY_CODE = new Map(LANGUAGES.map((language) => [language.code.toLowerCase(), language.code]));

/**
 * Maps any tag the OS, a stored preference or an old build may produce onto
 * one of the shipped codes. `zh` (the old Simplified Chinese id) stays mapped
 * to `zh-CN` so an upgraded install keeps its language.
 */
export function normalizeLanguage(value: string | null | undefined): LanguageCode {
  if (!value) return DEFAULT_LANGUAGE;
  const lower = value.trim().toLowerCase().replace(/_/g, "-");
  if (!lower) return DEFAULT_LANGUAGE;

  if (
    lower === "zh" ||
    lower.startsWith("zh-hans") ||
    lower.startsWith("zh-cn") ||
    lower === "zh-sg"
  ) {
    return "zh-CN";
  }
  if (
    lower.startsWith("zh-hant") ||
    lower.startsWith("zh-tw") ||
    lower === "zh-hk" ||
    lower === "zh-mo"
  ) {
    return "zh-TW";
  }

  const exact = BY_CODE.get(lower);
  if (exact) return exact;

  const base = lower.split("-")[0];
  const byBase = BY_CODE.get(base);
  if (byBase) return byBase;

  return DEFAULT_LANGUAGE;
}

export function isLanguageCode(value: string | null | undefined): value is LanguageCode {
  return typeof value === "string" && BY_CODE.has(value.toLowerCase());
}

export function languageDirection(code: LanguageCode): TextDirection {
  return LANGUAGES.find((language) => language.code === code)?.dir ?? "ltr";
}

export function languageNativeName(code: LanguageCode): string {
  return LANGUAGES.find((language) => language.code === code)?.nativeName ?? code;
}
