import { useAppTranslation } from "@/hooks/use-app-translation";

/**
 * The vault page shell. A0 reserves the route and the frame; F1 replaces this
 * placeholder with the lock, list, migration and password sections.
 */
export function VaultPage() {
  const { t } = useAppTranslation();

  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col gap-4">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold">{t("vault.title")}</h1>
        <p className="text-muted-foreground text-sm">{t("vault.subtitle")}</p>
      </header>
    </div>
  );
}
