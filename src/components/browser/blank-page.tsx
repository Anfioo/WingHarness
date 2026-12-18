import { AlertCircle, Globe, Plus } from "lucide-react";
import type { Link } from "@/commands";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";

export type BlankPageProps = {
  /** At most 12 entries, already sorted and truncated by the caller. */
  links: Link[];
  onOpen: (url: string) => void;
  onAddBookmark: () => void;
  /** While true, the grid shows placeholders instead of the empty state. */
  loading: boolean;
  /** The mapped copy of a failed bookmark read, or `null`. */
  error: string | null;
  onRetry: () => void;
};

/** The host of a bookmark URL, or an empty string when it cannot be read. */
function hostOf(url: string): string {
  try {
    const absolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`;
    return new URL(absolute).host;
  } catch {
    return "";
  }
}

/**
 * A blank tab's content: the bookmark grid.
 *
 * It is pure presentation — the caller owns the bookmark store and the tab
 * actions, so this page never fetches, subscribes or creates a webview.
 */
export function BlankPage({
  links,
  onOpen,
  onAddBookmark,
  loading,
  error,
  onRetry,
}: BlankPageProps) {
  const { t } = useAppTranslation();

  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-6 overflow-auto p-6">
      <div className="text-center">
        <h2 className="text-lg font-semibold">{t("browser.blank.title")}</h2>
        <p className="text-muted-foreground mt-1 text-sm">{t("browser.blank.hint")}</p>
      </div>

      {error && links.length > 0 && (
        <div
          role="alert"
          className="text-foreground flex w-full max-w-3xl items-start gap-2 rounded-lg border px-2.5 py-2 text-xs"
        >
          <AlertCircle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <Button
            variant="outline"
            size="xs"
            className="shrink-0"
            disabled={loading}
            onClick={onRetry}
          >
            {t("browser.common.retry")}
          </Button>
        </div>
      )}

      {error && links.length === 0 ? (
        <div role="alert" className="flex max-w-72 flex-col items-center gap-2 text-center">
          <AlertCircle aria-hidden className="text-foreground size-6" />
          <p className="text-foreground text-xs break-words">{error}</p>
          <Button variant="outline" size="sm" disabled={loading} onClick={onRetry}>
            {t("browser.common.retry")}
          </Button>
        </div>
      ) : loading && links.length === 0 ? (
        <div role="status" className="flex w-full flex-col items-center gap-2">
          <p className="text-muted-foreground text-xs">{t("browser.blank.loading")}</p>
          <div
            aria-hidden="true"
            className="grid w-full max-w-3xl grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4"
          >
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className="bg-muted h-[52px] animate-pulse rounded-md" />
            ))}
          </div>
        </div>
      ) : links.length > 0 ? (
        <div className="grid w-full max-w-3xl grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
          {links.map((link) => {
            const host = hostOf(link.url);
            return (
              <button
                key={link.id}
                type="button"
                title={link.url}
                onClick={() => onOpen(link.url)}
                className="hover:bg-muted/60 bg-card flex min-w-0 items-center gap-2 rounded-md border px-3 py-2 text-left transition-colors"
              >
                <Globe className="text-muted-foreground size-4 shrink-0" />
                <span className="min-w-0">
                  <span className="block truncate text-xs font-medium">
                    {host || link.label || link.url}
                  </span>
                  {link.label && host ? (
                    <span className="text-muted-foreground block truncate text-[11px]">
                      {link.label}
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      <Button variant="outline" size="sm" onClick={onAddBookmark}>
        <Plus className="size-3.5" />
        {t("browser.blank.addBookmark")}
      </Button>
    </div>
  );
}
