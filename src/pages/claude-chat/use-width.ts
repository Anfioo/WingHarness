import { useLayoutEffect, useState } from "react";

/**
 * Measures one element's own width so a layout follows the space it actually
 * has instead of the window width (the shell sidebar takes part of it).
 *
 * The element is tracked through state rather than a ref object: a layout that
 * swaps its root when it goes narrow replaces the measured element, and the
 * observer has to follow it. A callback reading a detached element reports 0
 * and would leave the narrow layout stuck.
 */
export function useElementWidth<T extends HTMLElement>() {
  const [element, setElement] = useState<T | null>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    if (!element) return;
    const update = () => {
      if (element.isConnected) setWidth(element.clientWidth);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  return [setElement, width] as const;
}
