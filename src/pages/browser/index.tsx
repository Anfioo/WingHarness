import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AppShell } from "@/components/app-shell";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { BookmarkDialog } from "@/components/browser/bookmark-dialog";
import { Button } from "@/components/ui/button";
import { browser as browserCommands, type Link } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useBrowserLinks } from "@/hooks/use-browser-links";
import { subscribeBrowserOpen } from "@/lib/browser-open";
import { DOCUMENT_ID } from "@/lib/document-id";
import { cn } from "@/lib/utils";
import AppsView from "./apps-view";
import WebView from "./web-view";

type BrowserView = "web" | "apps";

/**
 * The browser page shell: the view switch, the browsing-data clear, and the
 * hand-off between the sidebar's bookmark channel and the web view.
 *
 * `web-view.tsx` and `apps-view.tsx` are placeholders here — F1 and F2 replace
 * them whole, keeping their exported props. This file owns what the two views
 * share: which one is showing, the open request from the sidebar, and closing
 * the native tabs when the document goes away.
 */
export default function BrowserPage() {
  const { t } = useAppTranslation();

  const [view, setView] = useState<BrowserView>("web");
  // A URL handed over by a sidebar bookmark. The web view consumes it and calls
  // back, so the same request cannot open a second tab on a later render.
  const [openRequest, setOpenRequest] = useState<string | null>(null);
  // The bookmark store lives in F2's hook; the dialog only collects the entry
  // and hands it back, so saving stays one path for every caller.
  const { links, loading: linksLoading, save: saveLink } = useBrowserLinks();
  const [bookmarkOpen, setBookmarkOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);

  const onAddBookmark = useCallback(() => setBookmarkOpen(true), []);

  const saveBookmark = useCallback(
    async (link: Link) => {
      const creating = link.id === "";
      await saveLink(link);
      toast.success(t(creating ? "browser.bookmark.added" : "browser.bookmark.updated"));
    },
    [saveLink, t]
  );

  const onOpenRequestHandled = useCallback(() => setOpenRequest(null), []);

  // A child webview belongs to the window, not to the React page that asked for
  // it, so leaving the page does not remove it. Closing here is what keeps a
  // tab's page from staying painted over whatever the app shows next.
  useEffect(() => {
    const closeTabs = () =>
      void browserCommands
        .closeAll(DOCUMENT_ID)
        .catch((error: unknown) => console.error("Failed to close browser tabs:", error));

    window.addEventListener("pagehide", closeTabs);
    return () => window.removeEventListener("pagehide", closeTabs);
  }, []);

  // A sidebar bookmark asks for a URL before or after this page mounts; the
  // channel holds the request in the first case. Switching the view here means
  // the web view is mounted by the time it receives the URL.
  useEffect(
    () =>
      subscribeBrowserOpen((url) => {
        setView("web");
        setOpenRequest(url);
      }),
    []
  );

  const clearBrowsingData = async () => {
    try {
      const report = await browserCommands.clearData();
      // The clear is asynchronous; only claim what the backend confirmed.
      if (report.requested) toast.success(t("browser.clear.requested"));
      // No webview existed to ask: nothing was there to clear, not a failure.
      else if (!report.pending) toast.info(t("browser.clear.empty"));
      else toast.error(t("browser.error.internal"));
    } catch (error) {
      console.error("Failed to clear browsing data:", error);
      toast.error(t("browser.error.internal"));
    } finally {
      setClearOpen(false);
    }
  };

  return (
    <AppShell>
      <div className="flex h-full min-h-0 w-full min-w-0 flex-col gap-3">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-sm font-semibold">{t("browser.title")}</h1>
            <p className="text-muted-foreground truncate text-xs">{t("browser.subtitle")}</p>
          </div>

          <div className="flex items-center gap-2">
            <div className="bg-muted/40 flex items-center gap-1 rounded-md p-1">
              <button
                type="button"
                className={cn(
                  "rounded px-3 py-1 text-xs transition-colors",
                  view === "web"
                    ? "bg-background font-medium shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                )}
                onClick={() => setView("web")}
              >
                {t("browser.views.web")}
              </button>
              <button
                type="button"
                className={cn(
                  "rounded px-3 py-1 text-xs transition-colors",
                  view === "apps"
                    ? "bg-background font-medium shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                )}
                onClick={() => setView("apps")}
              >
                {t("browser.views.apps")}
              </button>
            </div>

            <Button variant="outline" size="sm" onClick={() => setClearOpen(true)}>
              {t("browser.clear.action")}
            </Button>
          </div>
        </header>

        <div className="relative min-h-0 flex-1 overflow-hidden rounded-md border">
          {view === "web" ? (
            <WebView
              openRequest={openRequest}
              onOpenRequestHandled={onOpenRequestHandled}
              links={links}
              linksLoading={linksLoading}
              onAddBookmark={onAddBookmark}
            />
          ) : (
            <AppsView />
          )}
        </div>
      </div>

      <BookmarkDialog
        open={bookmarkOpen}
        link={null}
        onOpenChange={setBookmarkOpen}
        onSave={saveBookmark}
      />

      <AlertDialog open={clearOpen} onOpenChange={setClearOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("browser.clear.title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("browser.clear.description")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("browser.bookmark.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                void clearBrowsingData();
              }}
            >
              {t("browser.clear.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppShell>
  );
}
