import { useLayoutEffect, useRef } from "react";

/** Restore the exact opener after the list swaps, even when names need CSS escaping. */
export function useDrillFocus(depth: number) {
  const list = useRef<HTMLDivElement>(null);
  const target = useRef<string | null>(null);
  useLayoutEffect(() => {
    const key = target.current;
    if (key === null || !list.current) return;
    target.current = null;
    const row = key
      ? Array.from(list.current.querySelectorAll<HTMLElement>("[data-drill]")).find(
          (el) => el.dataset.drill === key
        )
      : null;
    (row ?? list.current.querySelector<HTMLElement>("[data-back]") ?? list.current).focus();
  }, [depth]);
  return { list, target };
}
