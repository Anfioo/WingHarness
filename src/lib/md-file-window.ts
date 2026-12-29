/** The Markdown file path carried by a document window URL's `?path=`. */
export function mdFilePathFromSearch(search: string): string {
  return new URLSearchParams(search).get("path") ?? "";
}
