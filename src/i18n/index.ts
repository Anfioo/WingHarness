import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import {
  DEFAULT_LANGUAGE,
  LANGUAGES,
  languageDirection,
  normalizeLanguage,
  type LanguageCode,
} from "./languages";

type Resource = Record<string, unknown>;

function fileKey(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.json$/, "");
}

/** Assembles one language's files into the single `translation` namespace. */
function assemble(entries: Array<[string, Resource]>): Resource {
  const resource: Resource = {};
  // `app.json` seeds the root; `gitRepo` merges over the root's gitRepo slice.
  const ordered = [...entries].sort(([a], [b]) => (a === "app" ? -1 : b === "app" ? 1 : 0));
  for (const [name, data] of ordered) {
    if (name === "app") {
      Object.assign(resource, data);
    } else if (name === "sidebar-nav") {
      resource.sidebarNav = data;
    } else if (name === "gitRepo") {
      resource.gitRepo = { ...(resource.gitRepo as Resource | undefined), ...data };
    } else {
      resource[name] = data;
    }
  }
  return resource;
}

// English is the fallback every window needs, so it is bundled eagerly. Every
// other language is a lazy chunk loaded the first time it is selected.
const enModules = import.meta.glob("./locales/en/*.json", {
  eager: true,
  import: "default",
}) as Record<string, Resource>;
const enResource = assemble(Object.entries(enModules).map(([path, data]) => [fileKey(path), data]));

const lazyModules = import.meta.glob(["./locales/*/*.json", "!./locales/en/*.json"], {
  import: "default",
}) as Record<string, () => Promise<Resource>>;

const resourceCache = new Map<LanguageCode, Promise<Resource>>();

function loadResource(language: LanguageCode): Promise<Resource> {
  if (language === DEFAULT_LANGUAGE) return Promise.resolve(enResource);
  const cached = resourceCache.get(language);
  if (cached) return cached;
  const prefix = `./locales/${language}/`;
  const entries = Object.entries(lazyModules).filter(([path]) => path.startsWith(prefix));
  const promise = Promise.all(
    entries.map(async ([path, load]) => [fileKey(path), await load()] as [string, Resource])
  ).then(assemble);
  resourceCache.set(language, promise);
  return promise;
}

async function ensureResource(language: LanguageCode): Promise<void> {
  if (i18n.hasResourceBundle(language, "translation")) return;
  i18n.addResourceBundle(language, "translation", await loadResource(language), true, true);
}

function detectLanguage(): LanguageCode {
  try {
    const stored = window.localStorage.getItem("i18nextLng");
    if (stored) return normalizeLanguage(stored);
  } catch {
    // Storage can be unavailable; fall through to the navigator language.
  }
  return normalizeLanguage(typeof navigator === "undefined" ? undefined : navigator.language);
}

function applyDocumentLanguage(language: LanguageCode) {
  if (typeof document === "undefined") return;
  document.documentElement.lang = language;
  document.documentElement.dir = languageDirection(language);
}

function rememberLanguage(language: LanguageCode) {
  try {
    window.localStorage.setItem("i18nextLng", language);
  } catch {
    // Ignore storage failures; the language still applies for this session.
  }
}

i18n.use(initReactI18next).init({
  lng: detectLanguage(),
  fallbackLng: DEFAULT_LANGUAGE,
  supportedLngs: LANGUAGES.map((language) => language.code),
  load: "currentOnly",
  resources: {
    [DEFAULT_LANGUAGE]: { translation: enResource },
  },
  interpolation: { escapeValue: false },
});

/** Switches this window's language, loading its strings first if needed. */
export async function applyLanguage(language: string | undefined): Promise<void> {
  const code = normalizeLanguage(language);
  await ensureResource(DEFAULT_LANGUAGE);
  await ensureResource(code);
  if (normalizeLanguage(i18n.resolvedLanguage ?? i18n.language) !== code) {
    await i18n.changeLanguage(code);
  }
  applyDocumentLanguage(code);
  rememberLanguage(code);
}

let initPromise: Promise<void> | null = null;

/**
 * Loads the detected language before the first render so a non-English window
 * never flashes the fallback strings.
 */
export function initI18n(): Promise<void> {
  if (!initPromise) initPromise = applyLanguage(detectLanguage());
  return initPromise;
}

export default i18n;
