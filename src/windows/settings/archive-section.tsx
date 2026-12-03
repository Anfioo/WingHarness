import { ArchiveSettingsPanel } from "@/components/archive/settings-panel";
import { useAppTranslation } from "@/hooks/use-app-translation";

/** The archive partition of the system Settings window. */
export function ArchiveSection() {
  const { t } = useAppTranslation();

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">{t("archive.settings.title")}</h2>
      <ArchiveSettingsPanel />
    </div>
  );
}
