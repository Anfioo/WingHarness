import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { applyLanguage } from "@/i18n";
import { normalizeLanguage } from "@/i18n/languages";

export function useAppTranslation() {
  const { t, i18n } = useTranslation();

  useEffect(() => {
    const unlistenLanguageChanged = listen<{ language: string }>("language-changed", (event) => {
      void applyLanguage(event.payload.language);
    });

    return () => {
      unlistenLanguageChanged.then((fn) => fn());
    };
  }, []);

  return { t, language: normalizeLanguage(i18n.resolvedLanguage ?? i18n.language) };
}
