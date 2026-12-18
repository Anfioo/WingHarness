import { useCallback, useRef } from "react";

function canFocus(element: HTMLElement | null | undefined): element is HTMLElement {
  if (!element || !element.isConnected) return false;
  if ("disabled" in element && (element as HTMLButtonElement).disabled) return false;
  return true;
}

/**
 * Returns focus from a controlled dialog to the control that opened it.
 * Radix already restores focus when the source is still mounted; this hook
 * adds an explicit path for sources that disappear (a removed row, a button
 * replaced by a running task) and lets callers name the fallback.
 */
export function useDialogReturnFocus() {
  const source = useRef<HTMLElement | null>(null);

  const remember = useCallback((element?: HTMLElement | null) => {
    if (element !== undefined) {
      source.current = element;
      return;
    }
    const active = document.activeElement;
    source.current = active instanceof HTMLElement && active !== document.body ? active : null;
  }, []);

  const restore = useCallback((fallback?: () => HTMLElement | null | undefined) => {
    return (event: Event) => {
      event.preventDefault();
      const target = source.current;
      source.current = null;
      if (canFocus(target)) {
        target.focus();
        return;
      }
      const fallbackTarget = fallback?.();
      if (canFocus(fallbackTarget)) fallbackTarget.focus();
    };
  }, []);

  return { remember, restore };
}

/** A visible heading that can receive focus when the dialog source is gone. */
export function focusActiveHeading(): HTMLElement | null {
  const headings = Array.from(
    document.querySelectorAll<HTMLElement>("main h1, main h2, h3, [role='dialog'] h2")
  );
  const heading = headings.find((element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });
  if (!heading) return null;
  heading.tabIndex = -1;
  return heading;
}
