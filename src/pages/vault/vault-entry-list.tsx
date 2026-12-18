import type { VaultEntryView, VaultModule, VaultSetInput } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { VaultEntryRow } from "./vault-entry-row";

/** The order the five modules are listed in, whatever the vault stores. */
const MODULE_ORDER: VaultModule[] = ["servers", "mail", "database", "frp", "browser"];

type VaultEntryListProps = {
  entries: VaultEntryView[];
  /** The entry a module form asked this window to point at, if any. */
  highlightId: string | null;
  /** The located row; it stays a programmatic focus target after the highlight fades. */
  locatedId: string | null;
  onReveal: (id: string) => Promise<string>;
  onSave: (input: VaultSetInput) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
};

/** The unlocked vault, grouped by the module that owns each credential. */
export function VaultEntryList({
  entries,
  highlightId,
  locatedId,
  onReveal,
  onSave,
  onRemove,
}: VaultEntryListProps) {
  const { t } = useAppTranslation();

  return (
    <div className="flex flex-col gap-5">
      <p id="vault-list-action-hint" className="text-muted-foreground text-xs">
        {t("vault.list.actionHint")}
      </p>
      {MODULE_ORDER.map((module) => {
        const group = entries.filter((entry) => entry.module === module);
        if (group.length === 0) return null;
        const headingId = `vault-group-${module}`;
        return (
          <section key={module} className="space-y-2">
            <h2
              id={headingId}
              className="text-muted-foreground text-xs font-medium tracking-wide uppercase"
            >
              {t(`vault.module.${module}`)}
            </h2>
            <div className="divide-border divide-y overflow-hidden rounded-md border">
              {group.map((entry) => (
                <VaultEntryRow
                  key={entry.id}
                  entry={entry}
                  highlighted={entry.id === highlightId}
                  located={entry.id === locatedId}
                  groupHeadingId={headingId}
                  onReveal={onReveal}
                  onSave={onSave}
                  onRemove={onRemove}
                />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
