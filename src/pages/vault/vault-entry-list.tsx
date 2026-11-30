import type { VaultEntryView, VaultModule, VaultSetInput } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { VaultEntryRow } from "./vault-entry-row";

/** The order the four modules are listed in, whatever the vault stores. */
const MODULE_ORDER: VaultModule[] = ["servers", "mail", "database", "frp"];

type VaultEntryListProps = {
  entries: VaultEntryView[];
  onReveal: (id: string, password: string) => Promise<string>;
  onSave: (input: VaultSetInput, password: string | null) => Promise<void>;
  onRemove: (id: string, password: string | null) => Promise<void>;
};

/** The unlocked vault, grouped by the module that owns each credential. */
export function VaultEntryList({ entries, onReveal, onSave, onRemove }: VaultEntryListProps) {
  const { t } = useAppTranslation();

  return (
    <div className="flex flex-col gap-5">
      {MODULE_ORDER.map((module) => {
        const group = entries.filter((entry) => entry.module === module);
        if (group.length === 0) return null;
        return (
          <section key={module} className="space-y-2">
            <h2 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
              {t(`vault.module.${module}`)}
            </h2>
            <div className="flex flex-col gap-2">
              {group.map((entry) => (
                <VaultEntryRow
                  key={entry.id}
                  entry={entry}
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
