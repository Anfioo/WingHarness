/** The Markdown file path carried by a document window URL's `?path=`. */
export function mdFilePathFromSearch(search: string): string {
  return new URLSearchParams(search).get("path") ?? "";
}

/** Serialize batches so a second launch cannot overtake a slow file read or
 * open a duplicate before the first tab has been added to the store. */
export function mdLaunchHandler(
  drain: () => Promise<string[]>,
  open: (path: string) => Promise<void>
) {
  let pending = Promise.resolve();
  return () => {
    pending = pending
      .then(async () => {
        for (const path of await drain()) await open(path);
      })
      .catch((error: unknown) => {
        console.error("Failed to handle a Markdown file launch:", error);
      });
    return pending;
  };
}
