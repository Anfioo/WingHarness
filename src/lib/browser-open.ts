/**
 * The module-level channel a bookmark uses to ask the browser page for a URL.
 *
 * A sidebar entry and the browser page are separate components, and the URL
 * must not travel through the query string: the page keeps its tabs in React
 * state, and a navigation with a different search would remount it. So the
 * sidebar hands the URL to whoever is listening, then navigates to `/browser`.
 *
 * The two orders both have to work — the page already mounted, or the sidebar
 * navigating first and the page mounting afterwards — which is why a request
 * with no subscriber is kept until one registers.
 */

type BrowserOpenHandler = (url: string) => void;

const handlers = new Set<BrowserOpenHandler>();

/** A request made while no page was listening, delivered to the next one. */
let pending: string | null = null;

/** Asks the browser page to show `url`, reusing a tab already on it. */
export function requestBrowserOpen(url: string): void {
  if (handlers.size === 0) {
    pending = url;
    return;
  }
  for (const handler of handlers) handler(url);
}

/** Listens for those requests; returns the unsubscribe. */
export function subscribeBrowserOpen(handler: BrowserOpenHandler): () => void {
  handlers.add(handler);

  // Hand over a request made before this page was mounted, then clear it so a
  // later mount does not open the same page again.
  if (pending !== null) {
    const url = pending;
    pending = null;
    handler(url);
  }

  return () => {
    handlers.delete(handler);
  };
}

/**
 * The tab index to reuse for `url`, or `null` when none is on it.
 *
 * Comparison ignores case and trailing slashes; it does not normalize anything
 * else — turning a bare host into an absolute URL is `nav::normalize`'s job.
 */
export function findTabForUrl(urls: readonly (string | null)[], url: string): number | null {
  const target = comparable(url);
  for (let index = 0; index < urls.length; index += 1) {
    const candidate = urls[index];
    if (candidate !== null && comparable(candidate) === target) return index;
  }
  return null;
}

function comparable(url: string): string {
  return url.toLowerCase().replace(/\/+$/, "");
}
