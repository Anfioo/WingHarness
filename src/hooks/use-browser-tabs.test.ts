import { describe, expect, it } from "vitest";
import { nextActiveAfterClose, type BrowserTab } from "./use-browser-tabs";

const tabs: BrowserTab[] = [
  { id: "aaaaaaaa", url: "https://a.example/" },
  { id: "bbbbbbbb", url: "https://b.example/" },
  { id: "cccccccc", url: null },
];

describe("nextActiveAfterClose", () => {
  it("leaves the selection alone when another tab is closed", () => {
    expect(nextActiveAfterClose(tabs, "bbbbbbbb", "cccccccc")).toBe("bbbbbbbb");
  });

  it("prefers the tab on the left when the active one is closed", () => {
    expect(nextActiveAfterClose(tabs, "bbbbbbbb", "bbbbbbbb")).toBe("aaaaaaaa");
  });

  it("takes the tab on the right when the leftmost active one is closed", () => {
    expect(nextActiveAfterClose(tabs, "aaaaaaaa", "aaaaaaaa")).toBe("bbbbbbbb");
  });

  it("reports that a new blank tab is needed when the last one closes", () => {
    expect(nextActiveAfterClose([tabs[0]], "aaaaaaaa", "aaaaaaaa")).toBeNull();
  });

  it("keeps the active tab when the closed id is not in the list", () => {
    expect(nextActiveAfterClose(tabs, "bbbbbbbb", "dddddddd")).toBe("bbbbbbbb");
  });
});
