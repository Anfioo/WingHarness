import { AppShell } from "@/components/app-shell";
import { VaultPage } from "./vault-page";

/** The `/vault` route. F1 replaces the page body; the shell stays here. */
export default function VaultRoute() {
  return (
    <AppShell>
      <VaultPage />
    </AppShell>
  );
}
