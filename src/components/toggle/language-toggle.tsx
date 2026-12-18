import { Languages } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import i18n from "@/i18n";
import { emit } from "@tauri-apps/api/event";

export function LanguageToggle({ showLabel = false }: { showLabel?: boolean } = {}) {
  const { language, t } = useAppTranslation();
  const newLang = language === "zh" ? "en" : "zh";
  const label = t("language.toggle", { target: t(`language.${newLang}`) });

  const toggleLanguage = async () => {
    await i18n.changeLanguage(newLang);

    // Emit event to sync language across windows
    await emit("language-changed", { language: newLang });
  };

  return (
    <Button
      type="button"
      variant={showLabel ? "outline" : "ghost"}
      size={showLabel ? "sm" : "icon-sm"}
      onClick={toggleLanguage}
      className={
        showLabel
          ? "focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
          : "text-muted-foreground focus-visible:outline-foreground mr-1 size-7 focus-visible:outline-2 focus-visible:-outline-offset-2"
      }
      aria-label={label}
      title={label}
    >
      <Languages aria-hidden="true" className="size-4" />
      {showLabel && label}
    </Button>
  );
}
