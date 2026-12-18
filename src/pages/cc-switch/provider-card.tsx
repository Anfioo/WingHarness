import { Check, Copy, Loader2, Pencil, Trash2 } from "lucide-react";
import type { Provider } from "@/commands/services/ccs/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

type ProviderAction = "switch" | "copy" | "delete";

interface ProviderCardProps {
  provider: Provider;
  /** This provider is the one the app currently uses. */
  active: boolean;
  /** An action on this card is in flight. */
  busy: boolean;
  /** Which action is in flight on this card, for the busy feedback. */
  busyAction: ProviderAction | null;
  /** Another action anywhere in the list is in flight. */
  locked: boolean;
  onSwitch: (provider: Provider) => void;
  onEdit: (provider: Provider) => void;
  onCopy: (provider: Provider) => void;
  onDelete: (provider: Provider) => void;
}

/**
 * One provider tile: name, current marker, website, category and notes, with
 * switch / edit / duplicate / delete actions.
 */
export function ProviderCard({
  provider,
  active,
  busy,
  busyAction,
  locked,
  onSwitch,
  onEdit,
  onCopy,
  onDelete,
}: ProviderCardProps) {
  const { t } = useAppTranslation();
  const actionDisabled = busy || locked;
  const switching = busyAction === "switch";
  const copying = busyAction === "copy";
  const deleting = busyAction === "delete";

  return (
    <div
      data-ccs-provider-id={provider.id}
      aria-busy={busy || undefined}
      className={cn(
        "bg-card flex flex-col gap-3 rounded-xl border p-4 transition-colors",
        active && "border-primary ring-primary/20 ring-1"
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-sm font-medium" title={provider.name}>
              {provider.name}
            </span>
            {active && (
              <Badge className="shrink-0 gap-1" variant="secondary">
                <Check className="size-3" aria-hidden="true" />
                {t("cc-switch.provider.current")}
              </Badge>
            )}
          </div>
          {provider.websiteUrl && (
            <a
              href={provider.websiteUrl}
              target="_blank"
              rel="noreferrer"
              title={provider.websiteUrl}
              className="text-muted-foreground focus-visible:outline-foreground mt-0.5 block truncate text-xs hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              {provider.websiteUrl}
            </a>
          )}
        </div>
        {provider.category && (
          <Badge
            variant="outline"
            className="max-w-[40%] shrink-0 truncate text-xs"
            title={provider.category}
          >
            {provider.category}
          </Badge>
        )}
      </div>

      {provider.notes && (
        <p className="text-muted-foreground line-clamp-2 text-xs" title={provider.notes}>
          {provider.notes}
        </p>
      )}

      <div className="mt-auto flex items-center gap-1">
        {active ? (
          <span className="text-primary flex h-8 flex-1 items-center" aria-hidden="true">
            <Check className="size-4" />
          </span>
        ) : (
          <Button
            size="sm"
            variant="outline"
            className="flex-1"
            disabled={actionDisabled}
            onClick={() => onSwitch(provider)}
            aria-label={
              switching
                ? t("cc-switch.provider.switching")
                : t("cc-switch.provider.switchNamed", {
                    name: provider.name,
                    defaultValue: `Switch to ${provider.name}`,
                  })
            }
            title={provider.name}
          >
            {switching && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            {switching ? t("cc-switch.provider.switching") : t("cc-switch.provider.switch")}
          </Button>
        )}
        <Button
          size="icon-sm"
          variant="ghost"
          className="focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
          aria-label={t("cc-switch.provider.editNamed", {
            name: provider.name,
            defaultValue: `Edit ${provider.name}`,
          })}
          disabled={actionDisabled}
          onClick={() => onEdit(provider)}
        >
          <Pencil className="size-4" aria-hidden="true" />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          className="focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
          aria-label={t("cc-switch.provider.duplicateNamed", {
            name: provider.name,
            defaultValue: `Duplicate ${provider.name}`,
          })}
          disabled={actionDisabled}
          onClick={() => onCopy(provider)}
        >
          {copying ? (
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          ) : (
            <Copy className="size-4" aria-hidden="true" />
          )}
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          className="text-muted-foreground hover:bg-destructive/10 hover:text-foreground focus-visible:outline-foreground ml-1.5 focus-visible:outline-2 focus-visible:outline-offset-2"
          aria-label={t("cc-switch.provider.deleteNamed", {
            name: provider.name,
            defaultValue: `Delete ${provider.name}`,
          })}
          title={t("cc-switch.provider.deleteNamed", {
            name: provider.name,
            defaultValue: `Delete ${provider.name}`,
          })}
          disabled={actionDisabled}
          onClick={() => onDelete(provider)}
        >
          {deleting ? (
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          ) : (
            <Trash2 className="size-4" aria-hidden="true" />
          )}
        </Button>
      </div>
    </div>
  );
}
