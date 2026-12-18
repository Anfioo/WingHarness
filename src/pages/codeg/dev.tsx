import { useAppTranslation } from "@/hooks/use-app-translation";
import { DEV_BUILD } from "@/lib/dev-flag";
import { CodegApp } from "./page";

/**
 * Codeg, development mode: the same page on a `codeg-server` built from a
 * checkout.
 *
 * A stale deep link must not start the development service in a packaged app.
 */
export default function CodegDevPage() {
  const { t } = useAppTranslation();
  if (!DEV_BUILD) {
    return <p className="text-muted-foreground text-sm">{t("codeg.page.devOnly")}</p>;
  }
  return <CodegApp mode="dev" />;
}
