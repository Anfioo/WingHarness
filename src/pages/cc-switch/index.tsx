import { AppShell } from "@/components/app-shell";
import { ProvidersTab } from "./providers-tab";

/**
 * CC Switch page.
 *
 * Providers only: app visibility, version detection and config directories live
 * in Settings > App configuration, so there are no tabs here, just the provider
 * list.
 */
export default function CcSwitchPage() {
  return (
    <AppShell>
      <div className="flex w-full flex-col gap-4">
        <ProvidersTab />
      </div>
    </AppShell>
  );
}
