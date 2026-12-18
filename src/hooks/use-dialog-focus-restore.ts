// Restores keyboard focus to the control that opened a modal dialog.
//
// Radix Dialog/AlertDialog only restore focus to a `DialogTrigger`; every
// controlled dialog in these pages opens from local state and has no trigger,
// so closing one leaves focus on `document.body`. While a dialog is open this
// records the last focused control outside any dialog and, once the dialog
// leaves the DOM, returns focus there (skipping controls that disappeared with
// a menu).

import { useEffect } from "react";
import { focusActiveHeading } from "@/lib/dialog-return-focus";
import { usePageActive } from "@/lib/page-active";

const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]';

function isVisible(element: HTMLElement): boolean {
  return element.isConnected && element.getClientRects().length > 0;
}

function isDisabled(element: HTMLElement): boolean {
  return (
    (element instanceof HTMLButtonElement ||
      element instanceof HTMLInputElement ||
      element instanceof HTMLSelectElement ||
      element instanceof HTMLTextAreaElement) &&
    element.disabled
  );
}

export function useDialogFocusRestore(): void {
  const pageActive = usePageActive();
  useEffect(() => {
    // Cached pages stay mounted, but only the current page owns the focus history.
    if (!pageActive) return;
    const history: HTMLElement[] = [];
    let hadDialog = false;
    let restoreTimer: number | null = null;

    const remember = (element: HTMLElement | null) => {
      if (element === null || element === document.body) return;
      if (element.closest(DIALOG_SELECTOR) !== null) return;
      const index = history.indexOf(element);
      if (index >= 0) history.splice(index, 1);
      history.push(element);
      if (history.length > 8) history.shift();
    };

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.closest(DIALOG_SELECTOR) !== null) return;
      remember(target);
    };

    // Focus events are suppressed while the webview is not focused, so also
    // remember the control a click or keyboard activation came from.
    const onActivate = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const control = target.closest<HTMLElement>(
        'button, a[href], input, select, textarea, [role="button"], [role="menuitem"], [role="option"], [role="tab"], [role="switch"]'
      );
      if (control === null || control.closest(DIALOG_SELECTOR) !== null) return;
      remember(control);
    };

    const restore = () => {
      restoreTimer = null;
      if (document.querySelector(DIALOG_SELECTOR) !== null) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        active !== document.body &&
        active.isConnected &&
        active.closest(DIALOG_SELECTOR) === null
      ) {
        return;
      }
      while (history.length > 0) {
        const candidate = history.pop();
        if (
          candidate === undefined ||
          isDisabled(candidate) ||
          candidate.getAttribute("aria-disabled") === "true" ||
          !isVisible(candidate) ||
          candidate.closest(DIALOG_SELECTOR) !== null
        ) {
          continue;
        }
        candidate.focus({ preventScroll: true });
        if (document.activeElement === candidate) return;
      }
      focusActiveHeading()?.focus({ preventScroll: true });
    };

    const check = () => {
      const hasDialog = document.querySelector(DIALOG_SELECTOR) !== null;
      if (hasDialog) {
        hadDialog = true;
        if (restoreTimer !== null) {
          window.clearTimeout(restoreTimer);
          restoreTimer = null;
        }
        const active = document.activeElement;
        if (
          active instanceof HTMLElement &&
          active !== document.body &&
          active.closest(DIALOG_SELECTOR) === null
        ) {
          remember(active);
        }
        return;
      }
      if (!hadDialog) return;
      hadDialog = false;
      if (restoreTimer !== null) window.clearTimeout(restoreTimer);
      restoreTimer = window.setTimeout(restore, 0);
    };

    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("pointerdown", onActivate, true);
    document.addEventListener("click", onActivate, true);
    const observer = new MutationObserver(check);
    // These pages use Radix portals directly under body. Observing the entire
    // subtree would rescan the document on every virtual row or log update.
    observer.observe(document.body, { childList: true });
    check();

    return () => {
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("pointerdown", onActivate, true);
      document.removeEventListener("click", onActivate, true);
      observer.disconnect();
      if (restoreTimer !== null) window.clearTimeout(restoreTimer);
    };
  }, [pageActive]);
}
