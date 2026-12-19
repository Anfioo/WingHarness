import { Check, Languages } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { LANGUAGES, languageNativeName } from "@/i18n/languages";
import { changeAppLanguage } from "@/lib/app-language";

/** The language picker: every shipped language in its own script. */
export function LanguageToggle({ showLabel = false }: { showLabel?: boolean } = {}) {
  const { language, t } = useAppTranslation();
  const label = t("settings.appearance.language");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant={showLabel ? "outline" : "ghost"}
          size={showLabel ? "sm" : "icon-sm"}
          className={
            showLabel
              ? "focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
              : "text-muted-foreground focus-visible:outline-foreground mr-1 size-7 focus-visible:outline-2 focus-visible:-outline-offset-2"
          }
          aria-label={label}
          title={label}
        >
          <Languages aria-hidden="true" className="size-4" />
          {showLabel && languageNativeName(language)}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 overflow-y-auto">
        {LANGUAGES.map((item) => (
          <DropdownMenuItem key={item.code} onSelect={() => void changeAppLanguage(item.code)}>
            <Check
              aria-hidden="true"
              className={item.code === language ? "size-3.5 opacity-100" : "size-3.5 opacity-0"}
            />
            {item.nativeName}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
