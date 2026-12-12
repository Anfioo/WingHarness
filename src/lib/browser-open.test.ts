import { describe, expect, it } from "vitest";
import { findTabForUrl, requestBrowserOpen, subscribeBrowserOpen } from "./browser-open";

describe("findTabForUrl", () => {
  it("finds the tab already on the URL", () => {
    const urls = ["https://a.example/", "https://b.example/x", null];
    expect(findTabForUrl(urls, "https://b.example/x")).toBe(1);
  });

  it("ignores case and a trailing slash", () => {
    const urls = [null, "https://Example.com/Path/"];
    expect(findTabForUrl(urls, "https://example.com/Path")).toBe(1);
    expect(findTabForUrl(urls, "https://EXAMPLE.com/path")).toBe(1);
  });

  it("does not match a different path or host", () => {
    const urls = ["https://example.com/a", "https://other.example/"];
    expect(findTabForUrl(urls, "https://example.com/a/b")).toBeNull();
    expect(findTabForUrl(urls, "https://example.com/")).toBeNull();
  });

  it("skips blank tabs and reports no match", () => {
    expect(findTabForUrl([null, null], "https://example.com/")).toBeNull();
    expect(findTabForUrl([], "https://example.com/")).toBeNull();
  });
});

describe("browser open channel", () => {
  it("delivers a request to a subscriber and stops after unsubscribe", () => {
    const seen: string[] = [];
    const unsubscribe = subscribeBrowserOpen((url) => seen.push(url));

    requestBrowserOpen("https://one.example/");
    unsubscribe();
    requestBrowserOpen("https://two.example/");

    expect(seen).toEqual(["https://one.example/"]);
  });

  it("keeps a request made before the page mounted", () => {
    // No subscriber is registered at this point, so the URL is held.
    requestBrowserOpen("https://early.example/");

    const seen: string[] = [];
    subscribeBrowserOpen((url) => seen.push(url));

    expect(seen).toEqual(["https://early.example/"]);
  });
});
