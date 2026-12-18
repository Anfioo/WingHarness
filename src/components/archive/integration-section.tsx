// The Explorer integration switch: classic context-menu verbs and the
// "Open with" entry. The engine writes HKCU and echoes the resulting status
// back, so the switch always shows what the registry actually contains; a
// failed write leaves it where it was and reports why.

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ExternalLink, Link2, TriangleAlert } from "lucide-react";
import { openPath } from "@/commands";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useArchiveSettings } from "@/hooks/use-archive-settings";

/** The extensions the engine registers both extraction verbs for. */
const ARCHIVE_EXTENSIONS = ["zip", "7z", "rar", "tar", "gz", "tgz", "bz2", "xz"];

export function ArchiveIntegrationSection() {
  const { t } = useAppTranslation();
  const { integration, error, setIntegration, associate } = useArchiveSettings();
  const [pending, setPending] = useState(false);
  const [associating, setAssociating] = useState(false);
  const [tick, setTick] = useState(0);
  const requested = useRef<boolean | null>(null);
  const handledTick = useRef(0);

  const setEnabled = async (enabled: boolean) => {
    if (!integration?.supported || pending) return;
    requested.current = enabled;
    setPending(true);
    await setIntegration(enabled);
    setPending(false);
    setTick((value) => value + 1);
  };

  // The hook resolves either way; compare the echoed status with what was
  // asked for to tell a write from a rejection without the hook throwing.
  useEffect(() => {
    if (tick === 0 || handledTick.current === tick) return;
    handledTick.current = tick;
    const wanted = requested.current;
    if (wanted === null) return;
    if (error || (integration !== null && integration.enabled !== wanted)) {
      toast.error(t(error ?? "archive.errors.io"));
      return;
    }
    toast.success(t(wanted ? "archive.toast.integrationOn" : "archive.toast.integrationOff"));
  }, [tick, error, integration, t]);

  const openDefaultApps = async () => {
    try {
      await openPath("ms-settings:defaultapps");
    } catch (failure) {
      console.error("Failed to open the default apps settings:", failure);
    }
  };

  const associateFormats = async () => {
    if (!integration?.supported || pending || associating) return;
    setAssociating(true);
    const status = await associate();
    setAssociating(false);
    if (status) toast.success(t("archive.toast.associated"));
    else toast.error(t("archive.errors.io"));
  };

  const backendError = integration?.supported === true && integration.error !== null;

  return (
    <section className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h3 className="text-sm font-semibold">{t("archive.settings.integration")}</h3>
          <p className="text-muted-foreground text-xs">{t("archive.settings.integrationHint")}</p>
        </div>
        {integration === null ? (
          <Skeleton className="h-5 w-9 shrink-0 rounded-full" />
        ) : (
          <Switch
            checked={integration.enabled}
            disabled={!integration.supported || pending}
            onCheckedChange={(enabled) => void setEnabled(enabled)}
            aria-label={t("archive.settings.integration")}
          />
        )}
      </div>

      <p className="text-muted-foreground font-mono text-xs">
        {ARCHIVE_EXTENSIONS.map((extension) => `.${extension}`).join(" ")}
      </p>

      {(error || backendError) && (
        <p className="text-foreground flex items-start gap-1.5 text-xs" role="alert">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{t(error ?? "archive.errors.io")}</span>
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void associateFormats()}
          disabled={!integration?.supported || pending || associating}
        >
          <Link2 />
          {t("archive.settings.associate")}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => void openDefaultApps()}>
          <ExternalLink />
          {t("archive.settings.openDefaultApps")}
        </Button>
      </div>
    </section>
  );
}
