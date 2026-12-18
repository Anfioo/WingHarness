// Part of the one-mail module, adapted from OneMail
// (https://github.com/zhihui-hu/one-mail), AGPL-3.0-only.
// See `src-tauri/one-mail-core/UPSTREAM.md` for the porting record.

import { useLayoutEffect, useRef, useState } from "react";
import { AlertCircle, ChevronLeft, Users } from "lucide-react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { AppShell } from "@/components/app-shell";
import AccountDialog from "@/components/one-mail/account-dialog";
import AccountRail from "@/components/one-mail/account-rail";
import ComposerDialog from "@/components/one-mail/composer-dialog";
import ConversationList from "@/components/one-mail/conversation-list";
import ConversationPane from "@/components/one-mail/conversation-pane";
import MailStatusBar from "@/components/one-mail/mail-status-bar";
import OutboxPanel from "@/components/one-mail/outbox-panel";
import RawMessageDialog from "@/components/one-mail/raw-message-dialog";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useOneMailPage } from "@/hooks/use-one-mail-page";
import { OneMailPageProvider } from "./context";
import "@/components/one-mail/one-mail.css";

type Lane = "accounts" | "list" | "thread";

/**
 * The mail workspace: the account rail, the person list and the thread, plus
 * the status bar at the foot. The page is full-bleed inside the app shell so
 * the three lanes own the whole content area; the overlays (compose, account
 * form, raw message and outbox) stay inside the page and open no windows.
 */
export default function OneMailPage() {
  const page = useOneMailPage();
  const { t } = useAppTranslation();
  const workspace = useRef<HTMLDivElement>(null);
  const navigation = useRef<HTMLButtonElement>(null);
  const [compact, setCompact] = useState(false);
  const [lane, setLane] = useState<Lane>("list");
  const active = lane === "thread" && !page.selectedConversationKey ? "list" : lane;
  const account = page.accounts.find((item) => item.accountId === page.selectedAccountId);

  useLayoutEffect(() => {
    const element = workspace.current!;
    // Two minimum sidebar widths, two dividers and a usable reading column.
    const observer = new ResizeObserver(([entry]) => {
      const narrow = entry.contentRect.width < 220 + 260 + 2 + 320;
      if (!narrow && document.activeElement === navigation.current) {
        element
          .querySelector<HTMLElement>("[data-panel]:not([inert]) :is(input, button:enabled)")
          ?.focus({ preventScroll: true });
      }
      setCompact(narrow);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const previous = useRef<Lane>(active);
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = active;
    if (!compact) return;
    if (from === active) {
      if (workspace.current?.querySelector("[inert] :focus")) navigation.current?.focus();
      return;
    }
    const selector =
      active === "accounts"
        ? '.one-mail-sidebar [aria-pressed="true"]'
        : active === "list" && from === "thread"
          ? '.conversation-list [aria-current="true"]'
          : null;
    const target = selector ? workspace.current?.querySelector<HTMLElement>(selector) : null;
    (target ?? navigation.current)?.focus();
  }, [active, compact]);

  return (
    <OneMailPageProvider value={page}>
      <AppShell>
        <div
          ref={workspace}
          data-workspace="one-mail"
          onKeyDown={(event) => {
            if (
              !compact ||
              active === "list" ||
              event.key !== "Escape" ||
              event.defaultPrevented ||
              event.nativeEvent.isComposing
            )
              return;
            const target = event.target as HTMLElement;
            if (
              !event.currentTarget.contains(target) ||
              target.closest(
                'input, textarea, [contenteditable], [role="combobox"], [aria-expanded="true"][aria-haspopup]'
              )
            )
              return;
            event.preventDefault();
            setLane("list");
          }}
          className="bg-background -m-6 flex h-[calc(100%+3rem)] min-h-0 w-[calc(100%+3rem)] flex-col overflow-hidden"
        >
          {page.error && (
            <div
              role="alert"
              className="text-foreground flex shrink-0 items-start gap-1.5 border-b px-3 py-1.5 text-xs"
            >
              <AlertCircle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 break-words">{page.error}</span>
            </div>
          )}

          {compact && (
            <div className="flex shrink-0 items-center gap-2 border-b px-2 py-1">
              <Button
                ref={navigation}
                variant="ghost"
                size="sm"
                onClick={() => setLane(active === "list" ? "accounts" : "list")}
              >
                {active === "list" ? (
                  <Users data-icon="inline-start" />
                ) : (
                  <ChevronLeft data-icon="inline-start" />
                )}
                {active === "list"
                  ? t("oneMail.navigation.accounts")
                  : t("oneMail.navigation.back")}
              </Button>
              <span className="text-muted-foreground truncate text-xs" title={account?.email}>
                {account?.accountLabel ?? t("oneMail.accounts.allEmail")}
              </span>
            </div>
          )}
          <div className="flex min-h-0 min-w-0 flex-1">
            <Group
              id="one-mail-workspace"
              disabled={compact}
              data-compact={compact || undefined}
              className="min-h-0 flex-1"
            >
              <Panel
                id="one-mail-accounts"
                inert={compact && active !== "accounts"}
                defaultSize={260}
                minSize={220}
                maxSize={420}
                groupResizeBehavior="preserve-pixel-size"
                className="min-w-0 overflow-hidden"
              >
                <AccountRail onSelected={() => setLane("list")} />
              </Panel>
              <Separator className="bg-border w-px" />
              <Panel
                id="one-mail-conversations"
                inert={compact && active !== "list"}
                defaultSize={304}
                minSize={260}
                maxSize={440}
                groupResizeBehavior="preserve-pixel-size"
                className="min-w-0 overflow-hidden"
              >
                <ConversationList onOpened={() => setLane("thread")} />
              </Panel>
              <Separator className="bg-border w-px" />
              <Panel
                id="one-mail-thread"
                minSize={compact ? 0 : 320}
                inert={compact && active !== "thread"}
                className="min-w-0 overflow-hidden"
              >
                <ConversationPane />
              </Panel>
            </Group>
          </div>

          <MailStatusBar />
        </div>

        <ComposerDialog />
        <AccountDialog />
        <RawMessageDialog />
        <OutboxPanel />
      </AppShell>
    </OneMailPageProvider>
  );
}
