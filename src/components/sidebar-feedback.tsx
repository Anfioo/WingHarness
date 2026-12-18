import { AlertTriangle, Loader2, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSidebarStore } from "@/hooks/use-sidebar-store";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

export function SidebarFeedback({ compact = false }: { compact?: boolean }) {
  const { config, failed, loading, refresh } = useSidebarStore();
  const { t } = useAppTranslation();
  if (!failed && config) return null;
  const message = loading
    ? t("shell.reading")
    : config
      ? t("shell.stale")
      : t("sidebarManager.loadFailed");
  return (
    <div
      className={cn(
        "text-foreground flex shrink-0 items-center gap-2 text-xs",
        compact ? "justify-center" : "flex-wrap p-3"
      )}
    >
      <div
        role={loading ? "status" : "alert"}
        title={message}
        className={cn("flex items-center gap-2", compact && "sr-only")}
      >
        {loading ? (
          <Loader2 className="size-4 shrink-0 animate-spin" />
        ) : (
          <AlertTriangle className="size-4 shrink-0" />
        )}
        <span className={compact ? "sr-only" : undefined}>{message}</span>
      </div>
      {failed && (
        <Button
          variant="outline"
          size={compact ? "icon-sm" : "sm"}
          disabled={loading}
          onClick={() => void refresh()}
          title={`${message} ${t("shell.retry")}`}
          aria-label={`${message} ${t("shell.retry")}`}
        >
          {compact ? <RotateCw /> : t("shell.retry")}
        </Button>
      )}
    </div>
  );
}
