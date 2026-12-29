// The Markdown file-type registration switch: writes the HKCU ProgID and the
// "Open with" entries, and offers the explicit default-handler action plus the
// Windows default-apps shortcut. Mirrors the archive integration section.

import { useEffect, useState } from "react";
import { ExternalLink, Link2 } from "lucide-react";
import { toast } from "sonner";
import {
  mdAssociationAssociate,
  mdAssociationSet,
  mdAssociationStatus,
  openPath,
  type FileAssociationStatus,
} from "@/commands";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useAppTranslation } from "@/hooks/use-app-translation";

const MARKDOWN_EXTENSIONS = [".md", ".markdown"];

export function MdAssociationSection() {
  const { t } = useAppTranslation();
  const [status, setStatus] = useState<FileAssociationStatus | null>(null);
  const [pending, setPending] = useState(false);
  const [associating, setAssociating] = useState(false);

  useEffect(() => {
    let alive = true;
    mdAssociationStatus()
      .then((next) => {
        if (alive) setStatus(next);
      })
      .catch((error: unknown) => {
        console.error("Failed to read the Markdown file association:", error);
      });
    return () => {
      alive = false;
    };
  }, []);

  const setEnabled = async (enabled: boolean) => {
    if (!status?.supported || pending) return;
    setPending(true);
    try {
      const next = await mdAssociationSet(enabled);
      setStatus(next);
      toast.success(
        t(enabled ? "mdEditor.association.enabledToast" : "mdEditor.association.disabledToast")
      );
    } catch (error) {
      console.error("Failed to update the Markdown file association:", error);
      toast.error(t("mdEditor.association.failed"));
    } finally {
      setPending(false);
    }
  };

  const associate = async () => {
    if (!status?.supported || pending || associating) return;
    setAssociating(true);
    try {
      const next = await mdAssociationAssociate();
      setStatus(next);
      toast.success(t("mdEditor.association.associatedToast"));
    } catch (error) {
      console.error("Failed to associate the Markdown files:", error);
      toast.error(t("mdEditor.association.failed"));
    } finally {
      setAssociating(false);
    }
  };

  const openDefaultApps = () => {
    void openPath("ms-settings:defaultapps").catch((error: unknown) => {
      console.error("Failed to open the default apps settings:", error);
    });
  };

  return (
    <section className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h3 className="text-sm font-semibold">{t("mdEditor.association.title")}</h3>
          <p className="text-muted-foreground text-xs">{t("mdEditor.association.hint")}</p>
        </div>
        {status === null ? (
          <Skeleton className="h-5 w-9 shrink-0 rounded-full" />
        ) : (
          <Switch
            checked={status.enabled}
            disabled={!status.supported || pending}
            onCheckedChange={(enabled) => void setEnabled(enabled)}
            aria-label={t("mdEditor.association.title")}
          />
        )}
      </div>

      <p className="text-muted-foreground font-mono text-xs">{MARKDOWN_EXTENSIONS.join(" ")}</p>

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void associate()}
          disabled={!status?.supported || pending || associating}
        >
          <Link2 />
          {t("mdEditor.association.associate")}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={openDefaultApps}>
          <ExternalLink />
          {t("mdEditor.association.openDefaultApps")}
        </Button>
      </div>
    </section>
  );
}
