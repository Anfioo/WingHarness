import { TriangleAlert } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { StartupItem } from "@/commands";

export function StartupStatus({
  item,
  nameId,
  pending,
  unconfirmed,
  onChange,
}: {
  item: StartupItem;
  nameId: string;
  pending: boolean;
  unconfirmed: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const { t } = useAppTranslation();
  const label = item.enabled
    ? t("taskManager.startup.status.enabled")
    : t("taskManager.startup.status.disabled");
  const reasonId = `${nameId}-reason`;
  const reason = item.blocked ? t(`taskManager.startup.blocked.${item.blocked}`) : null;
  const unconfirmedText = t("taskManager.startup.unconfirmedHint");

  const descriptionId = reason ? reasonId : unconfirmed ? `${nameId}-unconfirmed` : undefined;

  const content = (
    <span className="flex min-w-0 items-center gap-2">
      <Switch
        checked={item.enabled}
        disabled={pending || Boolean(item.blocked)}
        onCheckedChange={onChange}
        aria-labelledby={nameId}
        aria-describedby={descriptionId}
      />
      <span className="text-muted-foreground text-xs">{label}</span>
      {unconfirmed && (
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                tabIndex={0}
                aria-label={unconfirmedText}
                className="focus-visible:outline-foreground inline-flex size-5 shrink-0 items-center justify-center rounded focus-visible:outline-2 focus-visible:-outline-offset-2"
              >
                <TriangleAlert className="size-3.5" aria-hidden />
              </span>
            </TooltipTrigger>
            <TooltipContent>{unconfirmedText}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
    </span>
  );

  if (!reason) {
    return (
      <>
        {content}
        {unconfirmed && (
          <span id={`${nameId}-unconfirmed`} className="sr-only">
            {unconfirmedText}
          </span>
        )}
      </>
    );
  }

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            aria-describedby={reasonId}
            className="focus-visible:outline-foreground inline-flex min-w-0 items-center rounded focus-visible:outline-2 focus-visible:-outline-offset-2"
          >
            {content}
          </span>
        </TooltipTrigger>
        <TooltipContent>{reason}</TooltipContent>
      </Tooltip>
      <span id={reasonId} className="sr-only">
        {reason}
      </span>
    </TooltipProvider>
  );
}
