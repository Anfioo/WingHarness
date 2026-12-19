import { emit } from "@tauri-apps/api/event";
import { applyLanguage } from "@/i18n";
import { normalizeLanguage, type LanguageCode } from "@/i18n/languages";

/**
 * Switches this window's language and tells every other window to follow.
 * The `language-changed` event is what keeps separate webviews in step.
 */
export async function changeAppLanguage(language: string): Promise<LanguageCode> {
  const code = normalizeLanguage(language);
  await applyLanguage(code);
  try {
    await emit("language-changed", { language: code });
  } catch (error) {
    console.error("Failed to notify other windows of the language change:", error);
  }
  return code;
}
