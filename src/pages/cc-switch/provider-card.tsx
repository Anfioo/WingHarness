import { Check, Copy, Pencil, Trash2 } from "lucide-react";
import type { Provider } from "@/commands/services/ccs/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

interface ProviderCardProps {
  provider: Provider;
  /** This provider is the one the app currently uses. */
  active: boolean;
  /** An action on this card is in flight. */
  busy: boolean;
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
  onSwitch,
  onEdit,
  onCopy,
  onDelete,
}: ProviderCardProps) {
  const { t } = useAppTranslation();

  return (
    <div
      className={cn(
        "bg-card flex flex-col gap-3 rounded-xl border p-4 shadow-sm transition-colors",
        active && "border-primary ring-primary/20 ring-1"
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-medium">{provider.name}</span>
            {active && (
              <Badge className="gap-1" variant="secondary">
                <Check className="size-3" />
                {t("cc-switch.provider.current")}
              </Badge>
            )}
          </div>
          {provider.websiteUrl && (
            <a
              href={provider.websiteUrl}
              target="_blank"
              rel="noreferrer"
              className="text-muted-foreground mt-0.5 block truncate text-xs hover:underline"
            >
              {provider.websiteUrl}
            </a>
          )}
        </div>
        {provider.category && (
          <Badge variant="outline" className="shrink-0 text-xs">
            {provider.category}
          </Badge>
        )}
      </div>

      {provider.notes && (
        <p className="text-muted-foreground line-clamp-2 text-xs" title={provider.notes}>
          {provider.notes}
        </p>
      )}

      <div className="mt-auto flex items-center gap-1.5">
        <Button
          size="sm"
          variant={active ? "secondary" : "default"}
          className="flex-1"
          disabled={active || busy}
          onClick={() => onSwitch(provider)}
        >
          {active ? t("cc-switch.provider.current") : t("cc-switch.provider.switch")}
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t("cc-switch.provider.edit")}
          disabled={busy}
          onClick={() => onEdit(provider)}
        >
          <Pencil className="size-4" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t("cc-switch.provider.duplicate", "Duplicate provider")}
          disabled={busy}
          onClick={() => onCopy(provider)}
        >
          <Copy className="size-4" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="text-destructive hover:text-destructive"
          aria-label={t("cc-switch.provider.delete", "Delete provider")}
          disabled={busy}
          onClick={() => onDelete(provider)}
        >
          <Trash2 className="size-4" />
        </Button>
      </div>
    </div>
  );
}
