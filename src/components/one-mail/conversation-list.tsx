// Part of the one-mail module, adapted from OneMail
// (https://github.com/zhihui-hu/one-mail), AGPL-3.0-only.
// See `src-tauri/one-mail-core/UPSTREAM.md` for the porting record.

import { useEffect, useRef, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { AlertCircle, Inbox, SearchX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useOneMailPageContext } from "@/pages/one-mail/context";
import MailFilters from "./mail-filters";
import { ConversationRow } from "./conversation-row";

/** The fixed row height the virtualizer assumes; the row fits inside it. */
const ROW_HEIGHT = 60;
const OVERSCAN = 8;
const SKELETON_ROWS = 6;

/**
 * The conversation lane: the search/filter header on top and the virtualized
 * person list below.
 *
 * The list owns its scroller, and reaching the end of the rendered range asks
 * the hook for the next page. The hook ignores that call while a page is in
 * flight or when nothing is left.
 */
export default function ConversationList({ onOpened }: { onOpened: () => void }) {
  const page = useOneMailPageContext();
  const { t } = useAppTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);

  const conversations = page.conversations;
  const { hasMoreConversations, loadMoreConversations, conversationsLoading } = page;

  const virtualizer = useVirtualizer({
    count: conversations.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: OVERSCAN,
    getItemKey: (index) => conversations[index]?.conversationKey ?? index,
  });

  const virtualItems = virtualizer.getVirtualItems();
  const lastIndex = virtualItems.length > 0 ? virtualItems[virtualItems.length - 1].index : -1;

  useEffect(() => {
    if (!hasMoreConversations || conversationsLoading) return;
    if (lastIndex < conversations.length - 1) return;
    loadMoreConversations();
  }, [
    hasMoreConversations,
    conversationsLoading,
    lastIndex,
    conversations.length,
    loadMoreConversations,
  ]);

  const hasAccounts = page.accounts.length > 0;
  const hasQuery = page.keyword.trim().length > 0;
  const hasFilters =
    page.filters.unreadOnly || page.filters.starredOnly || page.filters.range !== "all";
  const emptyBecauseOfQuery = hasQuery || hasFilters;
  const showError = page.conversationsError !== null;

  return (
    <div className="conversation-list flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-3 py-2">
        <MailFilters />
      </div>

      {/* An error with rows already loaded keeps the rows and adds the bar. */}
      {showError && conversations.length > 0 && (
        <div
          role="alert"
          className="text-foreground mx-2 mt-1 flex items-start gap-2 rounded-lg border px-2 py-1.5 text-xs"
        >
          <AlertCircle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{page.conversationsError}</span>
          <Button
            variant="outline"
            size="xs"
            className="shrink-0"
            onClick={page.reloadConversations}
          >
            {t("oneMail.common.retry")}
          </Button>
        </div>
      )}

      {showError && conversations.length === 0 ? (
        <ListState
          icon={<AlertCircle aria-hidden className="text-foreground size-6" />}
          text={page.conversationsError ?? t("oneMail.common.empty")}
          action={
            <Button variant="outline" size="sm" onClick={page.reloadConversations}>
              {t("oneMail.common.retry")}
            </Button>
          }
        />
      ) : conversationsLoading && conversations.length === 0 ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          {Array.from({ length: SKELETON_ROWS }, (_, index) => (
            <div
              key={index}
              className="flex items-center gap-3 px-3.5"
              style={{ height: ROW_HEIGHT }}
            >
              <Skeleton className="size-9 shrink-0 rounded-full" />
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <Skeleton className="h-3 w-1/2" />
                <Skeleton className="h-3 w-4/5" />
              </div>
            </div>
          ))}
        </div>
      ) : !hasAccounts ? (
        <ListState
          icon={<Inbox aria-hidden className="text-muted-foreground size-6" />}
          text={t("oneMail.accounts.noAccounts")}
        />
      ) : conversations.length === 0 ? (
        <ListState
          icon={<SearchX aria-hidden className="text-muted-foreground size-6" />}
          text={
            emptyBecauseOfQuery
              ? t("oneMail.conversations.noResults")
              : t("oneMail.conversations.empty")
          }
        />
      ) : (
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto pb-2">
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualItems.map((virtualItem) => {
              const conversation = conversations[virtualItem.index];
              if (!conversation) return null;
              return (
                <div
                  key={virtualItem.key}
                  className="absolute inset-x-0 top-0"
                  style={{
                    height: ROW_HEIGHT,
                    transform: `translateY(${virtualItem.start}px)`,
                  }}
                >
                  <ConversationRow
                    item={conversation}
                    selected={page.selectedConversationKey === conversation.conversationKey}
                    onOpen={(item) => {
                      page.openConversation(item);
                      onOpened();
                    }}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** A centered state card: the skeleton's slot for "loading / empty / failed". */
function ListState({ icon, text, action }: { icon: ReactNode; text: string; action?: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-4">
      <div className="flex max-w-64 flex-col items-center gap-2 rounded-xl border border-dashed px-4 py-8 text-center">
        {icon}
        <p className="text-muted-foreground text-xs">{text}</p>
        {action}
      </div>
    </div>
  );
}
