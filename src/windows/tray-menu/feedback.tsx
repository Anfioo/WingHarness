import { TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";

export function Feedback({
  message,
  detail,
  retry,
  dismiss,
}: {
  message: string;
  detail: string;
  retry?: () => void;
  dismiss?: () => void;
}) {
  const { t } = useAppTranslation();
  return (
    <div className="text-popover-foreground shrink-0 border-t px-2 py-1 text-xs">
      <div className="flex items-center gap-1">
        <TriangleAlert aria-hidden className="size-4 shrink-0" />
        <span role="alert" className="min-w-0 flex-1 wrap-anywhere">
          {message}
        </span>
        {retry && (
          <Button variant="outline" size="sm" onClick={retry}>
            {t("tray.retry")}
          </Button>
        )}
        {dismiss && (
          <Button variant="ghost" size="icon-xs" aria-label={t("tray.dismiss")} onClick={dismiss}>
            <X />
          </Button>
        )}
      </div>
      <details>
        <summary className="cursor-pointer underline">{t("tray.details")}</summary>
        <div
          tabIndex={0}
          className="max-h-[64px] overflow-y-auto wrap-anywhere whitespace-pre-wrap select-text"
        >
          {detail}
        </div>
      </details>
    </div>
  );
}
