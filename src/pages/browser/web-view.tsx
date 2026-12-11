import type { Link } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";

export type WebViewProps = {
  /** A URL handed over by a sidebar bookmark; consume it and call the callback. */
  openRequest: string | null;
  onOpenRequestHandled: () => void;
  /** Bookmark bodies, for the blank tab's grid. */
  links: Link[];
  linksLoading: boolean;
  onAddBookmark: () => void;
};

/**
 * The web view: tab bar, toolbar, address bar and the native page container.
 *
 * A0 builds only this compilable placeholder; F1 (W2) replaces the file whole
 * and keeps the props above, so the page shell never has to change.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- F1 (W2) consumes the props.
export default function WebView(_props: WebViewProps) {
  const { t } = useAppTranslation();

  return (
    <div className="text-muted-foreground flex h-full items-center justify-center text-sm">
      {t("browser.views.web")}
    </div>
  );
}
